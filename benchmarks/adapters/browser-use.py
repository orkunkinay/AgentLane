"""Model-free Browser Use's real Browser + Repl cell route. No raw-CDP substitute."""
import asyncio, json, sys
from pathlib import Path
from browser_use import Browser
from browser_use.repl.session import Repl

async def main():
    workspace=Path(sys.argv[2]); workspace.mkdir(parents=True,exist_ok=True)
    browser=Browser(cdp_url=sys.argv[1],keep_alive=True)
    repl=None
    try:
        env=await browser.start()
        repl=Repl(workspace,env,reattach=browser.reattach)
        await repl.start()
        print(json.dumps({'ready':True}),flush=True)
        for line in sys.stdin:
            q=json.loads(line); op=q['op']; code=''
            if op=='open': code='new_tab('+json.dumps(q['url'])+')'
            elif op=='navigate': code='goto_url('+json.dumps(q['url'])+')'
            elif op=='click': code=f"click_at_xy({q['x']},{q['y']})"
            elif op=='type': code='type_text('+json.dumps(q['text'])+')'
            elif op=='screenshot': code='capture_screenshot('+json.dumps(str(workspace/'shot.png'))+')'
            elif op=='snapshot': code="print(js('document.body.innerText'))"
            elif op=='close': code='close_tab()'
            elif op=='stop': break
            else: raise ValueError('Unsupported benchmark operation')
            try:
                result=await repl.call('exec',code,30)
                if op=='screenshot':
                    import base64
                    result['screenshot']=base64.b64encode((workspace/'shot.png').read_bytes()).decode()
                print(json.dumps({'id':q['id'],'result':result}),flush=True)
            except Exception as e: print(json.dumps({'id':q['id'],'error':str(e)}),flush=True)
    finally:
        if repl: await repl.close()
        await browser.stop()
asyncio.run(main())
