"use client";

import { useEffect } from "react";

/**
 * The part of the window a person can see, as CSS variables on <html>:
 * `--vv-height` (its height) and `--vv-top` (how far the browser panned
 * the page to get there). On a phone the on-screen keyboard shrinks it
 * while the layout viewport, and so `100dvh` on iOS, stays as it was; a
 * page sized to these stays on screen above the keyboard. Unset (no
 * `visualViewport`), CSS falls back to `100dvh` and 0.
 */
export function VisibleViewport() {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement.style;
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        root.setProperty("--vv-height", `${vv.height}px`);
        root.setProperty("--vv-top", `${vv.offsetTop}px`);
      });
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      cancelAnimationFrame(frame);
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      root.removeProperty("--vv-height");
      root.removeProperty("--vv-top");
    };
  }, []);
  return null;
}
