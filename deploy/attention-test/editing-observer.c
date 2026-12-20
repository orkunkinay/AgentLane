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
#include <fcntl.h>
#include <sys/stat.h>
#include <errno.h>
static volatile sig_atomic_t stopped=0;
static void finish(int value){(void)value;stopped=1;}
static long nowms(void){struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);return t.tv_sec*1000+t.tv_nsec/1000000;}
static Window active(Display*d,Window root,Atom prop){Atom type;int format;unsigned long n,left;unsigned char*v=NULL;Window result=0;if(XGetWindowProperty(d,root,prop,0,1,False,XA_WINDOW,&type,&format,&n,&left,&v)==Success&&n&&v)result=*(Window*)v;if(v)XFree(v);return result;}
static void key(Display*d,KeySym symbol){KeyCode k=XKeysymToKeycode(d,symbol);XTestFakeKeyEvent(d,k,True,CurrentTime);XTestFakeKeyEvent(d,k,False,CurrentTime);}
static void chord(Display*d,KeySym symbol){KeyCode ctrl=XKeysymToKeycode(d,XK_Control_L);XTestFakeKeyEvent(d,ctrl,True,CurrentTime);key(d,symbol);XTestFakeKeyEvent(d,ctrl,False,CurrentTime);}
static void text(Display*d,const char*value){for(const unsigned char*p=(const unsigned char*)value;*p;p++)key(d,(KeySym)*p);}
static void ack(int sequence,const char*command){printf("{\"ack\":%d,\"command\":\"%s\"}\n",sequence,command);fflush(stdout);}
int main(void){
#ifndef __linux__
 return 90;
#endif
 struct stat marker;
 if(!getenv("AGENTLANE_PRIVATE_DISPLAY")||strcmp(getenv("AGENTLANE_PRIVATE_DISPLAY"),"1")||!getenv("AGENTLANE_ATTENTION_EDITING")||strcmp(getenv("AGENTLANE_ATTENTION_EDITING"),"1")||!getenv("DISPLAY")||strcmp(getenv("DISPLAY"),":99")||access("/.dockerenv",F_OK)||stat("/run/agentlane-attention-test",&marker)||marker.st_uid!=0||!S_ISREG(marker.st_mode)||geteuid()==0)return 90;
 Display*d=XOpenDisplay(":99");if(!d)return 91;
 Window root=DefaultRootWindow(d),owner=XCreateSimpleWindow(d,root,0,0,1,1,0,0,0),focus,child,previousFocus,previousActive,expectedOwner=owner,previousOwner=owner;
 Atom clipboard=XInternAtom(d,"CLIPBOARD",False),utf8=XInternAtom(d,"UTF8_STRING",False),targets=XInternAtom(d,"TARGETS",False),activeProp=XInternAtom(d,"_NET_ACTIVE_WINDOW",False),pendingProperty=None;
 int revert,x,y,wx,wy,px,py;unsigned int mask;
 XSetSelectionOwner(d,clipboard,owner,CurrentTime);XTestFakeMotionEvent(d,-1,50,50,CurrentTime);XSync(d,False);XGetInputFocus(d,&previousFocus,&revert);previousActive=active(d,root,activeProp);XQueryPointer(d,root,&child,&child,&px,&py,&wx,&wy,&mask);
 char expected[128]="clip-initial",input[128];size_t used=0;int cycle=-1,step=0,sequence=0,copyPending=0,copySequence=0,generation=0,pendingGeneration=0,query=0;
 int samples=0,focusChanges=0,activeChanges=0,pointerChanges=0,ownerTransitions=0,plannedOwners=0,clipboardViolations=0,clipboardChecks=0,copyChecks=0,sentinelChecks=0,staleReplies=0,sentinelVersions=0,cycles=0,switches=0,verifiedGenerations=0,lastVerifiedGeneration=-1;
 long start=nowms(),lastSample=start,maxGap=0,nextCheck=start+100,copyDeadline=0,queryDeadline=0;
 signal(SIGINT,finish);signal(SIGTERM,finish);fcntl(STDIN_FILENO,F_SETFL,fcntl(STDIN_FILENO,F_GETFL)|O_NONBLOCK);
 puts("{\"event\":\"editing_observer_ready\"}");fflush(stdout);
 while(!stopped&&nowms()-start<180000){
  while(XPending(d)){
   XEvent event;XNextEvent(d,&event);
   if(event.type==SelectionRequest){XSelectionRequestEvent*r=&event.xselectionrequest;XEvent out={0};Atom property=r->property==None?r->target:r->property;out.xselection.type=SelectionNotify;out.xselection.display=d;out.xselection.requestor=r->requestor;out.xselection.selection=r->selection;out.xselection.target=r->target;out.xselection.time=r->time;out.xselection.property=None;
    if(r->target==utf8||r->target==XA_STRING){XChangeProperty(d,r->requestor,property,r->target,8,PropModeReplace,(unsigned char*)expected,strlen(expected));out.xselection.property=property;}
    else if(r->target==targets){Atom offered[]={targets,utf8,XA_STRING};XChangeProperty(d,r->requestor,property,XA_ATOM,32,PropModeReplace,(unsigned char*)offered,3);out.xselection.property=property;}
    XSendEvent(d,r->requestor,False,0,&out);
   }else if(event.type==SelectionNotify){
    if(event.xselection.property!=pendingProperty){staleReplies++;continue;}
    Atom type;int format;unsigned long n,left;unsigned char*v=NULL;int valid=event.xselection.property!=None&&XGetWindowProperty(d,owner,pendingProperty,0,256,True,AnyPropertyType,&type,&format,&n,&left,&v)==Success&&format==8&&left==0&&v&&n==strlen(expected)&&!memcmp(v,expected,n);
    if(pendingGeneration!=generation)staleReplies++;
    else if(valid){if(generation>0&&lastVerifiedGeneration!=generation){verifiedGenerations++;lastVerifiedGeneration=generation;}clipboardChecks++;if(expectedOwner==owner)sentinelChecks++;else copyChecks++;if(copyPending){copyPending=0;ack(copySequence,"copy");}}
    else clipboardViolations++;
    if(v)XFree(v);pendingProperty=None;
   }
  }
  XGetInputFocus(d,&focus,&revert);Window current=active(d,root,activeProp);XQueryPointer(d,root,&child,&child,&x,&y,&wx,&wy,&mask);
  if(focus!=previousFocus){focusChanges++;previousFocus=focus;}if(current!=previousActive){activeChanges++;previousActive=current;}if(x!=px||y!=py){pointerChanges++;px=x;py=y;}
  Window clipOwner=XGetSelectionOwner(d,clipboard);if(clipOwner!=previousOwner){ownerTransitions++;previousOwner=clipOwner;if(clipOwner!=expectedOwner&&!(copyPending&&expectedOwner==owner&&clipOwner!=None))clipboardViolations++;}
  if(copyPending&&expectedOwner==owner&&clipOwner!=owner&&clipOwner!=None){expectedOwner=clipOwner;plannedOwners++;}
  long now=nowms();if(now-lastSample>maxGap)maxGap=now-lastSample;lastSample=now;samples++;
  if(pendingProperty!=None&&now>queryDeadline){clipboardViolations++;pendingProperty=None;}
  if(copyPending&&now>copyDeadline){clipboardViolations++;puts("{\"error\":\"copy_timeout\"}");fflush(stdout);stopped=1;}
  if(now>=nextCheck&&pendingProperty==None&&(!copyPending||expectedOwner!=owner)){
   char name[64];snprintf(name,sizeof name,"AL_EDIT_CHECK_%d",++query);pendingProperty=XInternAtom(d,name,False);pendingGeneration=generation;queryDeadline=now+1000;XConvertSelection(d,clipboard,utf8,pendingProperty,owner,CurrentTime);nextCheck=now+100;
  }
  ssize_t n=read(STDIN_FILENO,input+used,sizeof(input)-used-1);
  if(n==0){stopped=1;}else if(n>0){used+=(size_t)n;input[used]=0;char*newline=strchr(input,'\n');
   if(!newline&&used==sizeof(input)-1){stopped=1;clipboardViolations++;}
   else if(newline){if(newline!=input+used-1||copyPending){stopped=1;clipboardViolations++;}else{
    *newline=0;int value=-1;char extra;const char*command=NULL;sequence++;
    if(!strcmp(input,"stop")){command="stop";stopped=1;}
    else if(step==0&&sscanf(input,"begin %3d%c",&value,&extra)==1&&value==cycle+1&&value<120){cycle=value;chord(d,XK_a);char buffer[64];snprintf(buffer,sizeof buffer,"draft-%04d-abcd",cycle);text(d,buffer);step=1;command="begin";}
    else if(step==1&&!strcmp(input,"delete")){KeyCode shift=XKeysymToKeycode(d,XK_Shift_L);XTestFakeKeyEvent(d,shift,True,CurrentTime);for(int i=0;i<4;i++)key(d,XK_Left);XTestFakeKeyEvent(d,shift,False,CurrentTime);key(d,XK_BackSpace);step=2;command="delete";}
    else if(step==2&&!strcmp(input,"insert")){text(d,"edit");step=3;command="insert";}
    else if(step==3&&!strcmp(input,"select")){chord(d,XK_a);step=4;command="select";}
    else if(step==4&&!strcmp(input,"copy")){snprintf(expected,sizeof expected,"draft-%04d-edit",cycle);generation++;expectedOwner=owner;copyPending=1;copySequence=sequence;copyDeadline=now+1500;chord(d,XK_c);step=5;command="copy";}
    else if(step==5&&!strcmp(input,"endpaste")){key(d,XK_End);chord(d,XK_v);step=6;command="endpaste";}
    else if(step==6&&sscanf(input,"clip %3d%c",&value,&extra)==1&&value==cycle){snprintf(expected,sizeof expected,"clip-%04d",cycle);generation++;XSetSelectionOwner(d,clipboard,owner,CurrentTime);expectedOwner=owner;previousOwner=owner;ownerTransitions++;plannedOwners++;sentinelVersions++;step=7;command="clip";}
    else if(step==7&&!strcmp(input,"paste")){chord(d,XK_v);step=0;cycles++;command="paste";}
    else if(step==0&&getenv("AGENTLANE_ATTENTION_TABS")&&!strcmp(getenv("AGENTLANE_ATTENTION_TABS"),"1")&&!strcmp(input,"switch")){chord(d,XK_Tab);switches++;command="switch";}
    if(!command){clipboardViolations++;stopped=1;puts("{\"error\":\"invalid_command\"}");fflush(stdout);}else{XSync(d,False);if(strcmp(command,"copy"))ack(sequence,command);}
   }used=0;}
  }else if(errno!=EAGAIN&&errno!=EINTR){stopped=1;}
  XFlush(d);usleep(10000);
 }
 XTestFakeKeyEvent(d,XKeysymToKeycode(d,XK_Control_L),False,CurrentTime);XTestFakeKeyEvent(d,XKeysymToKeycode(d,XK_Shift_L),False,CurrentTime);XSync(d,False);
 printf("{\"event\":\"editing_observer_final\",\"samples\":%d,\"durationMs\":%ld,\"maxSampleGapMs\":%ld,\"focusChanges\":%d,\"activeWindowChanges\":%d,\"pointerChanges\":%d,\"clipboardViolations\":%d,\"clipboardChecks\":%d,\"copyChecks\":%d,\"sentinelChecks\":%d,\"staleClipboardReplies\":%d,\"ownerTransitions\":%d,\"plannedClipboardOwners\":%d,\"sentinelVersions\":%d,\"cycles\":%d,\"switches\":%d,\"partialStep\":%d,\"verifiedClipboardGenerations\":%d,\"pendingClipboardChecks\":%d}\n",samples,nowms()-start,maxGap,focusChanges,activeChanges,pointerChanges,clipboardViolations,clipboardChecks,copyChecks,sentinelChecks,staleReplies,ownerTransitions,plannedOwners,sentinelVersions,cycles,switches,step,verifiedGenerations,pendingProperty!=None);fflush(stdout);XCloseDisplay(d);return 0;
}
