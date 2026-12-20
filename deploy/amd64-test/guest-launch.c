#include <unistd.h>
#include <grp.h>
#include <sys/prctl.h>
#include <linux/capability.h>
#include <stdio.h>
int main(void){for(int i=0;i<=CAP_LAST_CAP;i++){if(prctl(PR_CAPBSET_DROP,i,0,0,0)){perror("cap drop");return 1;}}if(setgroups(0,0)||setgid(1000)||setuid(1000)||prctl(PR_SET_NO_NEW_PRIVS,1,0,0,0)){perror("identity");return 1;}char *args[]={"/bin/sh","-c","id; grep Cap /proc/self/status; export HOME=/tmp/home; node deploy/worker/sandbox-smoke.mjs; echo GUEST_SANDBOX_EXIT=$?; node deploy/worker/collection-smoke.mjs; echo GUEST_COLLECTION_EXIT=$?",0};execv(args[0],args);perror("exec");return 1;}
