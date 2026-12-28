"""A picture of a tab that is not in front. Chromium draws nothing there, and the browser library waits for a drawing until its time is up, 15 seconds
each look at the page. While a screencast is on, Chromium does draw the tab, and it stays where it is: what the user looks at is not touched.
If no picture comes all the same, the answer goes out without one; the text of the page is there anyway. Test: tests/hidden_page_test.py."""
import asyncio

LONGEST = 2   # seconds for the picture
LEFT = set()  # late ones still tidying up


def install(watchdog):
    usual = watchdog.on_ScreenshotEvent

    async def picture(self, event):
        target, running = self.browser_session.get_focused_target(), None
        try:
            if target and target.target_type in ('page', 'tab'):
                session = await self.browser_session.get_or_create_cdp_session(target.target_id, focus=False)
                send, ident = session.cdp_client.send, session.session_id
                state = await send.Runtime.evaluate(params=dict(expression='document.visibilityState', returnByValue=True), session_id=ident)
                if state['result'].get('value') == 'hidden':
                    running = send, ident
                    await send.Page.startScreencast(params=dict(format='jpeg', quality=1, maxWidth=16, maxHeight=16), session_id=ident)
            return await usual(self, event)
        finally:
            if running:
                await asyncio.shield(running[0].Page.stopScreencast(session_id=running[1]))

    async def on_ScreenshotEvent(self, event):
        # Not wait_for: that waits until the late one has tidied up, and tidying up can hang just like the picture itself.
        taking = asyncio.create_task(picture(self, event))
        LEFT.add(taking)
        taking.add_done_callback(lambda task: (LEFT.discard(task), task.cancelled() or task.exception()))
        try:
            done, _ = await asyncio.wait([taking], timeout=LONGEST)
        finally:
            taking.done() or taking.cancel()
        if not done:
            raise RuntimeError('no picture of the page in time')   # a TimeoutError is reported as the library's own 15 seconds
        return taking.result()
    watchdog.on_ScreenshotEvent = on_ScreenshotEvent
