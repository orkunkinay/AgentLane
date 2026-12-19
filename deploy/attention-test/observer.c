#include <X11/Xlib.h>
#include <X11/Xatom.h>
#include <X11/keysym.h>
#include <X11/extensions/XTest.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <time.h>
static volatile sig_atomic_t stop=0;
static void done(int signal){stop=1;}
static long ms(){struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);return t.tv_sec*1000+t.tv_nsec/1000000;}
static Window active(Display*d,Window root,Atom prop){Atom type;int fmt;unsigned long n,left;unsigned char*value=NULL;Window result=0;if(XGetWindowProperty(d,root,prop,0,1,False,XA_WINDOW,&type,&fmt,&n,&left,&value)==Success&&n&&value)result=*(Window*)value;if(value)XFree(value);return result;}
int main(){
 if(!getenv("AGENTLANE_PRIVATE_DISPLAY")||strcmp(getenv("AGENTLANE_PRIVATE_DISPLAY"),"1")||!getenv("DISPLAY")||strcmp(getenv("DISPLAY"),":99")||access("/.dockerenv",F_OK)||access("/run/agentlane-attention-test",F_OK)||geteuid()==0)return 90;
 Display*d=XOpenDisplay(":99");if(!d)return 91;Window root=DefaultRootWindow(d),clip=XCreateSimpleWindow(d,root,0,0,1,1,0,0,0),focus,child;int revert,x,y,wx,wy;unsigned int mask;
 Atom clipboard=XInternAtom(d,"CLIPBOARD",False),utf8=XInternAtom(d,"UTF8_STRING",False),activeProp=XInternAtom(d,"_NET_ACTIVE_WINDOW",False),check=XInternAtom(d,"AL_CLIP_CHECK",False);
 XSetSelectionOwner(d,clipboard,clip,CurrentTime);XTestFakeMotionEvent(d,-1,50,50,CurrentTime);XSync(d,False);
 XGetInputFocus(d,&focus,&revert);Window baseline=focus,baseActive=active(d,root,activeProp);XQueryPointer(d,root,&child,&child,&x,&y,&wx,&wy,&mask);int basex=x,basey=y,focusChanges=0,activeChanges=0,pointerChanges=0,clipboardChanges=0,keys=0,samples=0,checks=0;Window previousFocus=focus,previousActive=baseActive;int previousx=x,previousy=y;long start=ms(),nextKey=start+100,nextCheck=start+200,lastSample=start,maxGap=0;signal(SIGINT,done);signal(SIGTERM,done);
 puts("observer_ready");fflush(stdout);
 while(!stop&&ms()-start<120000){
  while(XPending(d)){XEvent event;XNextEvent(d,&event);if(event.type==SelectionRequest){XSelectionRequestEvent*r=&event.xselectionrequest;XEvent out={0};out.xselection.type=SelectionNotify;out.xselection.display=d;out.xselection.requestor=r->requestor;out.xselection.selection=r->selection;out.xselection.target=r->target;out.xselection.time=r->time;out.xselection.property=None;if(r->target==utf8){const char*s="agentlane-private-clipboard-sentinel";XChangeProperty(d,r->requestor,r->property,utf8,8,PropModeReplace,(unsigned char*)s,strlen(s));out.xselection.property=r->property;}XSendEvent(d,r->requestor,False,0,&out);}else if(event.type==SelectionNotify&&event.xselection.property==check){Atom type;int fmt;unsigned long n,left;unsigned char*v=NULL;XGetWindowProperty(d,clip,check,0,100,True,AnyPropertyType,&type,&fmt,&n,&left,&v);if(v&&n==strlen("agentlane-private-clipboard-sentinel")&&!memcmp(v,"agentlane-private-clipboard-sentinel",n))checks++;else clipboardChanges++;if(v)XFree(v);}}
  XGetInputFocus(d,&focus,&revert);Window currentActive=active(d,root,activeProp);XQueryPointer(d,root,&child,&child,&x,&y,&wx,&wy,&mask);if(focus!=previousFocus){focusChanges++;previousFocus=focus;}if(currentActive!=previousActive){activeChanges++;previousActive=currentActive;}if(x!=previousx||y!=previousy){pointerChanges++;previousx=x;previousy=y;}if(XGetSelectionOwner(d,clipboard)!=clip)clipboardChanges++;
  long now=ms();if(now-lastSample>maxGap)maxGap=now-lastSample;lastSample=now;if(now>=nextKey){KeyCode code=XKeysymToKeycode(d,XK_x);XTestFakeKeyEvent(d,code,True,CurrentTime);XTestFakeKeyEvent(d,code,False,CurrentTime);keys++;nextKey=now+100;}if(now>=nextCheck){XConvertSelection(d,clipboard,utf8,check,clip,CurrentTime);nextCheck=now+200;}XFlush(d);samples++;usleep(10000);
 }
 XSync(d,False);printf("{\"samples\":%d,\"durationMs\":%ld,\"keysSent\":%d,\"maxSampleGapMs\":%ld,\"focusChanges\":%d,\"activeWindowChanges\":%d,\"pointerChanges\":%d,\"clipboardViolations\":%d,\"clipboardChecks\":%d,\"initialPointer\":[%d,%d],\"initialFocus\":%lu,\"initialActive\":%lu}\n",samples,ms()-start,keys,maxGap,focusChanges,activeChanges,pointerChanges,clipboardChanges,checks,basex,basey,baseline,baseActive);XCloseDisplay(d);return 0;
}
