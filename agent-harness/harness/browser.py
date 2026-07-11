"""Browser launch + page-settle logic.

Camoufox is the stealth engine (Playwright-compatible). We keep a thin wrapper so
the rest of the harness never cares which engine is behind it. Set ENGINE=chromium
or ENGINE=firefox to fall back to vanilla Playwright (e.g. on a locked-down box).
"""
import os
import contextlib


class Browser:
    def __init__(self, headless=None):
        self.engine = os.getenv("ENGINE", "camoufox").lower()
        self.headless = headless if headless is not None else os.getenv("HEADLESS", "0") == "1"
        self._ctx = None      # camoufox context manager, if used
        self._pw = None       # playwright, if used
        self.browser = None
        self.page = None

    def start(self):
        if self.engine == "camoufox":
            from camoufox.sync_api import Camoufox
            # humanize=True adds human-like cursor movement; os spoofs fingerprint.
            self._ctx = Camoufox(headless=self.headless, humanize=True, os=["windows", "macos"])
            self.browser = self._ctx.__enter__()
            self.page = self.browser.new_page()
        else:
            from playwright.sync_api import sync_playwright
            self._pw = sync_playwright().start()
            launcher = getattr(self._pw, "firefox" if self.engine == "firefox" else "chromium")
            args = [] if self.engine == "firefox" else ["--no-sandbox", "--disable-dev-shm-usage"]
            self.browser = launcher.launch(headless=self.headless, args=args)
            self.page = self.browser.new_page()
        # Wider desktop viewport so heavy PL e-commerce layouts (price rail, etc.)
        # are fully captured in screenshots. 16:9 to match the preview panel.
        with contextlib.suppress(Exception):
            self.page.set_viewport_size({
                "width": int(os.getenv("VIEWPORT_W", "1536")),
                "height": int(os.getenv("VIEWPORT_H", "864")),
            })
        self.page.set_default_timeout(20000)
        # auto-accept JS dialogs (e.g. a demo store's "Product added" alert) so an
        # unhandled dialog can't block the loop
        def _accept_dialog(d):
            with contextlib.suppress(Exception):
                d.accept()
        self.page.on("dialog", _accept_dialog)
        return self.page

    def goto(self, url):
        self.page.goto(url, wait_until="domcontentloaded", timeout=30000)
        self.settle()

    def settle(self, timeout=8000):
        """Wait for the page to stop moving: network idle + a short paint delay.
        This is most of what separates a harness that works from a script that flakes."""
        with contextlib.suppress(Exception):
            self.page.wait_for_load_state("networkidle", timeout=timeout)
        with contextlib.suppress(Exception):
            self.page.wait_for_timeout(400)

    def screenshot(self, path):
        with contextlib.suppress(Exception):
            self.page.screenshot(path=path, full_page=False)

    def close(self):
        with contextlib.suppress(Exception):
            if self._ctx is not None:
                self._ctx.__exit__(None, None, None)
            elif self.browser is not None:
                self.browser.close()
        with contextlib.suppress(Exception):
            if self._pw is not None:
                self._pw.stop()
