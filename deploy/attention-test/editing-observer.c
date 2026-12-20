#include <X11/Xatom.h>
#include <X11/Xlib.h>
#include <X11/extensions/XTest.h>
#include <X11/keysym.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#define INPUT_BYTES 128
#define CLIPBOARD_BYTES 128
#define MAX_CYCLES 120
#define MAX_DURATION_MS 180000
#define CHECK_INTERVAL_MS 100
#define CHECK_TIMEOUT_MS 1000
#define COPY_TIMEOUT_MS 1500

static volatile sig_atomic_t stopped = 0;
static volatile sig_atomic_t x_error_seen = 0;

struct counters {
    int samples;
    int focus_changes;
    int active_changes;
    int pointer_changes;
    int owner_transitions;
    int planned_owners;
    int clipboard_violations;
    int clipboard_checks;
    int copy_checks;
    int sentinel_checks;
    int stale_replies;
    int sentinel_versions;
    int cycles;
    int switches;
    int verified_generations;
};

struct observer {
    Display *display;
    Window root;
    Window owner;
    Window previous_focus;
    Window previous_active;
    Window expected_owner;
    Window previous_owner;
    Atom clipboard;
    Atom utf8;
    Atom targets;
    Atom active_property;
    Atom pending_property;
    int previous_x;
    int previous_y;
    int cycle;
    int step;
    int sequence;
    int copy_pending;
    int copy_sequence;
    int generation;
    int pending_generation;
    int query_sequence;
    int last_verified_generation;
    long start;
    long last_sample;
    long max_gap;
    long next_check;
    long copy_deadline;
    long query_deadline;
    char expected[CLIPBOARD_BYTES];
    char input[INPUT_BYTES];
    size_t input_used;
    struct counters counts;
};

static void finish(int signal_number)
{
    (void)signal_number;
    stopped = 1;
}

static int on_x_error(Display *display, XErrorEvent *event)
{
    (void)display;
    (void)event;
    x_error_seen = 1;
    return 0;
}

static long milliseconds(void)
{
    struct timespec value;
    if (clock_gettime(CLOCK_MONOTONIC, &value) != 0) {
        return -1;
    }
    return value.tv_sec * 1000 + value.tv_nsec / 1000000;
}

static int private_environment(void)
{
#ifndef __linux__
    return 0;
#else
    struct stat marker;
    const char *private_mode = getenv("AGENTLANE_PRIVATE_DISPLAY");
    const char *editing_mode = getenv("AGENTLANE_ATTENTION_EDITING");
    const char *display = getenv("DISPLAY");

    if (!private_mode || strcmp(private_mode, "1") != 0 ||
        !editing_mode || strcmp(editing_mode, "1") != 0 ||
        !display || strcmp(display, ":99") != 0 ||
        access("/.dockerenv", F_OK) != 0 ||
        lstat("/run/agentlane-attention-test", &marker) != 0) {
        return 0;
    }
    return marker.st_uid == 0 && S_ISREG(marker.st_mode) &&
           (marker.st_mode & 0222) == 0 && geteuid() != 0 &&
           getuid() == geteuid();
#endif
}

static void fail(struct observer *state, const char *code)
{
    state->counts.clipboard_violations++;
    stopped = 1;
    /* Callers supply fixed literals only, never page or clipboard contents. */
    printf("{\"error\":\"%s\"}\n", code);
    fflush(stdout);
}

static int synchronize(struct observer *state)
{
    XSync(state->display, False);
    if (x_error_seen) {
        fail(state, "x11_protocol");
        return 0;
    }
    return 1;
}

static int active_window(struct observer *state, Window *result)
{
    Atom type = None;
    int format = 0;
    unsigned long count = 0;
    unsigned long remaining = 0;
    unsigned char *value = NULL;
    int status = XGetWindowProperty(state->display, state->root,
                                    state->active_property, 0, 1, False,
                                    XA_WINDOW, &type, &format, &count,
                                    &remaining, &value);
    int valid = status == Success && type == XA_WINDOW && format == 32 &&
                count == 1 && remaining == 0 && value != NULL;
    if (valid) {
        *result = *(Window *)value;
    }
    if (value) {
        XFree(value);
    }
    return valid;
}

static int pointer_position(struct observer *state, int *x, int *y)
{
    Window root_return;
    Window child_return;
    int window_x;
    int window_y;
    unsigned int mask;
    return XQueryPointer(state->display, state->root, &root_return,
                         &child_return, x, y, &window_x, &window_y, &mask) &&
           root_return == state->root;
}

static int key_event(struct observer *state, KeySym symbol, Bool pressed)
{
    KeyCode code = XKeysymToKeycode(state->display, symbol);
    if (!code || !XTestFakeKeyEvent(state->display, code, pressed, CurrentTime)) {
        fail(state, "key_dispatch");
        return 0;
    }
    return 1;
}

static int key(struct observer *state, KeySym symbol)
{
    int pressed = key_event(state, symbol, True);
    int released = key_event(state, symbol, False);
    return pressed && released;
}

static int chord(struct observer *state, KeySym symbol)
{
    int pressed = key_event(state, XK_Control_L, True);
    int typed = pressed && key(state, symbol);
    int released = key_event(state, XK_Control_L, False);
    return pressed && typed && released;
}

static int type_text(struct observer *state, const char *text)
{
    const unsigned char *position = (const unsigned char *)text;
    for (; *position; position++) {
        if (!key(state, (KeySym)*position)) {
            return 0;
        }
    }
    return 1;
}

static void acknowledge(int sequence, const char *command)
{
    printf("{\"ack\":%d,\"command\":\"%s\"}\n", sequence, command);
    fflush(stdout);
}

static int initialize(struct observer *state)
{
    int event_base;
    int error_base;
    int major;
    int minor;
    int revert;

    state->display = XOpenDisplay(":99");
    if (!state->display ||
        !XTestQueryExtension(state->display, &event_base, &error_base,
                             &major, &minor)) {
        return 0;
    }
    XSetErrorHandler(on_x_error);
    state->root = DefaultRootWindow(state->display);
    state->owner = XCreateSimpleWindow(state->display, state->root,
                                       0, 0, 1, 1, 0, 0, 0);
    if (!state->owner) {
        return 0;
    }
    state->clipboard = XInternAtom(state->display, "CLIPBOARD", False);
    state->utf8 = XInternAtom(state->display, "UTF8_STRING", False);
    state->targets = XInternAtom(state->display, "TARGETS", False);
    state->active_property = XInternAtom(state->display,
                                        "_NET_ACTIVE_WINDOW", False);
    if (!state->clipboard || !state->utf8 || !state->targets ||
        !state->active_property) {
        return 0;
    }
    state->cycle = -1;
    state->last_verified_generation = -1;
    strcpy(state->expected, "clip-initial");
    state->expected_owner = state->owner;
    state->previous_owner = state->owner;

    XSetSelectionOwner(state->display, state->clipboard, state->owner, CurrentTime);
    if (!XTestFakeMotionEvent(state->display, -1, 50, 50, CurrentTime) ||
        !synchronize(state) ||
        XGetSelectionOwner(state->display, state->clipboard) != state->owner ||
        !XGetInputFocus(state->display, &state->previous_focus, &revert) ||
        !active_window(state, &state->previous_active) ||
        !pointer_position(state, &state->previous_x, &state->previous_y)) {
        return 0;
    }
    state->start = milliseconds();
    if (state->start < 0) {
        return 0;
    }
    state->last_sample = state->start;
    state->next_check = state->start + CHECK_INTERVAL_MS;
    return 1;
}

static void serve_clipboard(struct observer *state, XSelectionRequestEvent *request)
{
    XEvent response = {0};
    Atom property = request->property == None ? request->target : request->property;
    response.xselection.type = SelectionNotify;
    response.xselection.display = state->display;
    response.xselection.requestor = request->requestor;
    response.xselection.selection = request->selection;
    response.xselection.target = request->target;
    response.xselection.time = request->time;
    response.xselection.property = None;

    if (request->selection == state->clipboard &&
        (request->target == state->utf8 || request->target == XA_STRING)) {
        XChangeProperty(state->display, request->requestor, property,
                        request->target, 8, PropModeReplace,
                        (unsigned char *)state->expected,
                        (int)strlen(state->expected));
        response.xselection.property = property;
    } else if (request->selection == state->clipboard &&
               request->target == state->targets) {
        Atom offered[] = {state->targets, state->utf8, XA_STRING};
        XChangeProperty(state->display, request->requestor, property,
                        XA_ATOM, 32, PropModeReplace,
                        (unsigned char *)offered, 3);
        response.xselection.property = property;
    }
    if (!XSendEvent(state->display, request->requestor, False, 0, &response)) {
        fail(state, "clipboard_response");
    }
}

static void receive_clipboard(struct observer *state, XSelectionEvent *event)
{
    Atom type = None;
    int format = 0;
    unsigned long count = 0;
    unsigned long remaining = 0;
    unsigned char *value = NULL;

    if (event->requestor != state->owner ||
        event->selection != state->clipboard || event->target != state->utf8) {
        state->counts.stale_replies++;
        return;
    }
    if (event->property == None) {
        /* A None reply has no property identifier. Never attribute it to a
         * newer generation or turn it into successful clipboard evidence. */
        if (state->pending_property != None) {
            fail(state, "clipboard_unavailable");
        } else {
            state->counts.stale_replies++;
        }
        return;
    }
    if (event->property != state->pending_property) {
        state->counts.stale_replies++;
        XDeleteProperty(state->display, state->owner, event->property);
        return;
    }

    int status = XGetWindowProperty(state->display, state->owner,
                                    state->pending_property, 0, 256, True,
                                    AnyPropertyType, &type, &format, &count,
                                    &remaining, &value);
    int valid = status == Success && format == 8 &&
                (type == state->utf8 || type == XA_STRING) && remaining == 0 &&
                value != NULL && count == strlen(state->expected) &&
                memcmp(value, state->expected, count) == 0;

    if (state->pending_generation != state->generation) {
        state->counts.stale_replies++;
    } else if (valid) {
        if (state->generation > 0 &&
            state->last_verified_generation != state->generation) {
            state->counts.verified_generations++;
            state->last_verified_generation = state->generation;
        }
        state->counts.clipboard_checks++;
        if (state->expected_owner == state->owner) {
            state->counts.sentinel_checks++;
        } else {
            state->counts.copy_checks++;
        }
        if (state->copy_pending) {
            state->copy_pending = 0;
            acknowledge(state->copy_sequence, "copy");
        }
    } else {
        state->counts.clipboard_violations++;
    }
    if (value) {
        XFree(value);
    }
    state->pending_property = None;
}

static void process_events(struct observer *state)
{
    int processed = 0;
    while (!stopped && XPending(state->display)) {
        XEvent event;
        if (++processed > 1024) {
            fail(state, "event_limit");
            return;
        }
        XNextEvent(state->display, &event);
        if (event.type == SelectionRequest) {
            serve_clipboard(state, &event.xselectionrequest);
        } else if (event.type == SelectionNotify) {
            receive_clipboard(state, &event.xselection);
        }
    }
    if (x_error_seen) {
        fail(state, "x11_protocol");
    }
}

static void sample_desktop(struct observer *state)
{
    long now;
    Window focus;
    Window active;
    int revert;
    int x;
    int y;
    if (!XGetInputFocus(state->display, &focus, &revert) ||
        !active_window(state, &active) || !pointer_position(state, &x, &y)) {
        fail(state, "desktop_sample");
        return;
    }
    if (focus != state->previous_focus) {
        state->counts.focus_changes++;
        state->previous_focus = focus;
    }
    if (active != state->previous_active) {
        state->counts.active_changes++;
        state->previous_active = active;
    }
    if (x != state->previous_x || y != state->previous_y) {
        state->counts.pointer_changes++;
        state->previous_x = x;
        state->previous_y = y;
    }
    Window owner = XGetSelectionOwner(state->display, state->clipboard);
    if (owner != state->previous_owner) {
        state->counts.owner_transitions++;
        state->previous_owner = owner;
        if (owner != state->expected_owner &&
            !(state->copy_pending && state->expected_owner == state->owner &&
              owner != None)) {
            state->counts.clipboard_violations++;
        }
    }
    if (state->copy_pending && state->expected_owner == state->owner &&
        owner != state->owner && owner != None) {
        state->expected_owner = owner;
        state->counts.planned_owners++;
    }
    now = milliseconds();
    if (now < 0) {
        fail(state, "clock_failed");
        return;
    }
    if (now - state->last_sample > state->max_gap) {
        state->max_gap = now - state->last_sample;
    }
    state->last_sample = now;
    state->counts.samples++;
}

static void request_clipboard(struct observer *state, long now)
{
    if (state->pending_property != None && now > state->query_deadline) {
        state->counts.clipboard_violations++;
        XDeleteProperty(state->display, state->owner, state->pending_property);
        state->pending_property = None;
    }
    if (state->copy_pending && now > state->copy_deadline) {
        fail(state, "copy_timeout");
        return;
    }
    if (now >= state->next_check && state->pending_property == None &&
        (!state->copy_pending || state->expected_owner != state->owner)) {
        char name[64];
        int length = snprintf(name, sizeof name, "AL_EDIT_CHECK_%d",
                               ++state->query_sequence);
        if (length < 0 || (size_t)length >= sizeof name) {
            fail(state, "query_limit");
            return;
        }
        state->pending_property = XInternAtom(state->display, name, False);
        if (!state->pending_property) {
            fail(state, "query_atom");
            return;
        }
        state->pending_generation = state->generation;
        state->query_deadline = now + CHECK_TIMEOUT_MS;
        XConvertSelection(state->display, state->clipboard, state->utf8,
                           state->pending_property, state->owner, CurrentTime);
        state->next_check = now + CHECK_INTERVAL_MS;
    }
}

static int command_index(const char *input, const char *prefix)
{
    size_t length = strlen(prefix);
    if (strncmp(input, prefix, length) != 0) {
        return -1;
    }
    const char *digits = input + length;
    size_t count = strlen(digits);
    if (count == 0 || count > 3) {
        return -1;
    }
    int value = 0;
    for (size_t i = 0; i < count; i++) {
        if (digits[i] < '0' || digits[i] > '9') {
            return -1;
        }
        value = value * 10 + digits[i] - '0';
    }
    return value;
}

static int delete_selection(struct observer *state)
{
    int pressed = key_event(state, XK_Shift_L, True);
    int moved = pressed;
    for (int i = 0; moved && i < 4; i++) {
        moved = key(state, XK_Left);
    }
    int released = key_event(state, XK_Shift_L, False);
    return pressed && moved && released && key(state, XK_BackSpace);
}

static void dispatch_command(struct observer *state, const char *input, long now)
{
    const char *command = NULL;
    int successful = 1;
    int value = command_index(input, "begin ");
    state->sequence++;

    if (strcmp(input, "stop") == 0) {
        command = "stop";
        stopped = 1;
    } else if (state->step == 0 && value == state->cycle + 1 && value < MAX_CYCLES) {
        char text[64];
        state->cycle = value;
        snprintf(text, sizeof text, "draft-%04d-abcd", state->cycle);
        successful = chord(state, XK_a) && type_text(state, text);
        state->step = 1;
        command = "begin";
    } else if (state->step == 1 && strcmp(input, "delete") == 0) {
        successful = delete_selection(state);
        state->step = 2;
        command = "delete";
    } else if (state->step == 2 && strcmp(input, "insert") == 0) {
        successful = type_text(state, "edit");
        state->step = 3;
        command = "insert";
    } else if (state->step == 3 && strcmp(input, "select") == 0) {
        successful = chord(state, XK_a);
        state->step = 4;
        command = "select";
    } else if (state->step == 4 && strcmp(input, "copy") == 0) {
        snprintf(state->expected, sizeof state->expected,
                  "draft-%04d-edit", state->cycle);
        state->generation++;
        state->expected_owner = state->owner;
        state->copy_pending = 1;
        state->copy_sequence = state->sequence;
        state->copy_deadline = now + COPY_TIMEOUT_MS;
        successful = chord(state, XK_c);
        state->step = 5;
        command = "copy";
    } else if (state->step == 5 && strcmp(input, "endpaste") == 0) {
        successful = key(state, XK_End) && chord(state, XK_v);
        state->step = 6;
        command = "endpaste";
    } else if (state->step == 6 &&
               command_index(input, "clip ") == state->cycle) {
        snprintf(state->expected, sizeof state->expected,
                  "clip-%04d", state->cycle);
        state->generation++;
        XSetSelectionOwner(state->display, state->clipboard,
                           state->owner, CurrentTime);
        state->expected_owner = state->owner;
        state->previous_owner = state->owner;
        state->counts.owner_transitions++;
        state->counts.planned_owners++;
        state->counts.sentinel_versions++;
        state->step = 7;
        command = "clip";
    } else if (state->step == 7 && strcmp(input, "paste") == 0) {
        successful = chord(state, XK_v);
        state->step = 0;
        state->counts.cycles++;
        command = "paste";
    } else if (state->step == 0 && state->counts.cycles > 0 &&
               state->counts.switches < state->counts.cycles &&
               getenv("AGENTLANE_ATTENTION_TABS") &&
               strcmp(getenv("AGENTLANE_ATTENTION_TABS"), "1") == 0 &&
               strcmp(input, "switch") == 0) {
        successful = chord(state, XK_Tab);
        state->counts.switches++;
        command = "switch";
    }
    if (!command) {
        fail(state, "invalid_command");
        return;
    }
    if (successful && synchronize(state)) {
        if (strcmp(command, "clip") == 0 &&
            XGetSelectionOwner(state->display, state->clipboard) != state->owner) {
            fail(state, "clipboard_owner");
            return;
        }
        if (strcmp(command, "copy") != 0) {
            acknowledge(state->sequence, command);
        }
    }
}

static void read_command(struct observer *state, long now)
{
    if (state->input_used >= sizeof state->input - 1) {
        fail(state, "input_limit");
        return;
    }
    size_t available = sizeof state->input - state->input_used - 1;
    ssize_t count = read(STDIN_FILENO, state->input + state->input_used, available);
    if (count == 0) {
        fail(state, "input_closed");
        return;
    }
    if (count < 0) {
        if (errno != EAGAIN && errno != EINTR) {
            fail(state, "input_read");
        }
        return;
    }
    state->input_used += (size_t)count;
    if (memchr(state->input, '\0', state->input_used) != NULL) {
        fail(state, "invalid_command");
        return;
    }
    state->input[state->input_used] = '\0';
    char *newline = strchr(state->input, '\n');
    if (!newline) {
        if (state->input_used == sizeof state->input - 1) {
            fail(state, "input_limit");
        }
        return;
    }
    if (newline != state->input + state->input_used - 1 || state->copy_pending) {
        fail(state, "command_overlap");
        return;
    }
    *newline = '\0';
    dispatch_command(state, state->input, now);
    state->input_used = 0;
}

static void summary(struct observer *state)
{
    struct counters *c = &state->counts;
    long end = milliseconds();
    if (end < 0) {
        fail(state, "clock_failed");
    }
    long duration = end < state->start ? 0 : end - state->start;
    printf("{\"event\":\"editing_observer_final\","
           "\"samples\":%d,\"durationMs\":%ld,\"maxSampleGapMs\":%ld,"
           "\"focusChanges\":%d,\"activeWindowChanges\":%d,"
           "\"pointerChanges\":%d,\"clipboardViolations\":%d,"
           "\"clipboardChecks\":%d,\"copyChecks\":%d,"
           "\"sentinelChecks\":%d,\"staleClipboardReplies\":%d,"
           "\"ownerTransitions\":%d,\"plannedClipboardOwners\":%d,"
           "\"sentinelVersions\":%d,\"cycles\":%d,\"switches\":%d,"
           "\"partialStep\":%d,\"verifiedClipboardGenerations\":%d,"
           "\"pendingClipboardChecks\":%d}\n",
           c->samples, duration, state->max_gap, c->focus_changes,
           c->active_changes, c->pointer_changes, c->clipboard_violations,
           c->clipboard_checks, c->copy_checks, c->sentinel_checks,
           c->stale_replies, c->owner_transitions, c->planned_owners,
           c->sentinel_versions, c->cycles, c->switches, state->step,
           c->verified_generations, state->pending_property != None);
    fflush(stdout);
}

int main(void)
{
    struct observer state = {0};
    if (!private_environment()) {
        return 90;
    }
    int flags = fcntl(STDIN_FILENO, F_GETFL);
    if (flags < 0 || fcntl(STDIN_FILENO, F_SETFL, flags | O_NONBLOCK) < 0) {
        return 92;
    }
    if (!initialize(&state)) {
        if (state.display) {
            XCloseDisplay(state.display);
        }
        return 91;
    }
    signal(SIGINT, finish);
    signal(SIGTERM, finish);
    puts("{\"event\":\"editing_observer_ready\"}");
    fflush(stdout);

    while (!stopped) {
        long now = milliseconds();
        if (now < 0) {
            fail(&state, "clock_failed");
            break;
        }
        if (now - state.start >= MAX_DURATION_MS) {
            break;
        }
        process_events(&state);
        if (stopped) {
            break;
        }
        sample_desktop(&state);
        if (stopped) {
            break;
        }
        now = milliseconds();
        if (now < 0) {
            fail(&state, "clock_failed");
            break;
        }
        request_clipboard(&state, now);
        if (stopped) {
            break;
        }
        read_command(&state, now);
        XFlush(state.display);
        usleep(10000);
    }
    /* Always release our fixed modifiers before closing the private display. */
    key_event(&state, XK_Control_L, False);
    key_event(&state, XK_Shift_L, False);
    synchronize(&state);
    summary(&state);
    XCloseDisplay(state.display);
    return 0;
}
