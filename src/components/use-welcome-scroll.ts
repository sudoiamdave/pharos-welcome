"use client";

import { useEffect, useRef, type RefObject } from "react";

type SmoothScroll = {
  raf(time: number): void;
  scrollTo(target: number, options: { duration: number }): void;
  destroy(): void;
};

type SmoothScrollConstructor = new (options: {
  lerp: number;
  smoothWheel: boolean;
  wheelMultiplier: number;
  anchors: boolean;
}) => SmoothScroll;

const smootherUrl = "https://cdn.jsdelivr.net/npm/lenis@1.1.13/dist/lenis.min.js";
const smootherIntegrity = "sha384-B2WBjDzEjJpYvhmi2UyEn7rektqkf5suS6sNoyyrf0EBAwBHdkiXxIlU0V5Ru2ed";
const motionAllowed = "(min-width: 821px) and (prefers-reduced-motion: no-preference)";
const reducedMotion = "(prefers-reduced-motion: reduce)";

function clamp(value: number) {
  return Math.max(0, Math.min(value, 1));
}

function updateStory(story: HTMLElement, progress: number) {
  const activation = 1 - clamp((progress - .43) / .06);
  const sponsorship = clamp((progress - .59) / .10);
  story.style.setProperty("--activation", activation.toFixed(3));
  story.style.setProperty("--sponsorship", sponsorship.toFixed(3));
  story.style.setProperty("--activation-fill", clamp(progress / .55).toFixed(3));
  story.style.setProperty("--sponsorship-fill", clamp((progress - .55) / .45).toFixed(3));
  story.dataset.chapter = sponsorship > .02 ? "sponsorship" : activation > .02 ? "activation" : "interlude";
}

function useSmoothScroll() {
  const engine = useRef<SmoothScroll>(null);

  useEffect(() => {
    const query = window.matchMedia(motionAllowed);
    const global = window as Window & { Lenis?: SmoothScrollConstructor };
    let frame = 0;
    let script: HTMLScriptElement | undefined;

    function tick(time: number) {
      if (!engine.current) return;
      engine.current.raf(time);
      frame = requestAnimationFrame(tick);
    }

    function start() {
      if (!query.matches || !global.Lenis || engine.current) return;
      engine.current = new global.Lenis({ lerp: .085, smoothWheel: true, wheelMultiplier: 1, anchors: true });
      frame = requestAnimationFrame(tick);
    }

    function update() {
      if (!query.matches) {
        cancelAnimationFrame(frame);
        engine.current?.destroy();
        engine.current = null;
        return;
      }
      if (global.Lenis) start();
      else if (!script) {
        script = document.createElement("script");
        script.src = smootherUrl;
        script.integrity = smootherIntegrity;
        script.crossOrigin = "anonymous";
        script.async = true;
        script.addEventListener("load", start, { once: true });
        document.head.append(script);
      }
    }

    query.addEventListener("change", update);
    update();
    return () => {
      query.removeEventListener("change", update);
      cancelAnimationFrame(frame);
      engine.current?.destroy();
      engine.current = null;
      script?.removeEventListener("load", start);
      script?.remove();
    };
  }, []);

  return engine;
}

export function useWelcomeScroll(
  landingRef: RefObject<HTMLDivElement | null>,
  storyRef: RefObject<HTMLElement | null>,
  actionsRef: RefObject<HTMLElement | null>,
) {
  const smoother = useSmoothScroll();

  function nextSection() {
    const story = storyRef.current?.getBoundingClientRect();
    const secondChapter = document.getElementById("sponsorship-chapter")?.getBoundingClientRect();
    const actions = actionsRef.current?.getBoundingClientRect();
    if (!story || !secondChapter || !actions) return;
    const y = window.scrollY;
    const height = window.innerHeight;
    const desktopMotion = window.matchMedia(motionAllowed).matches;
    const storyStart = y + story.top;
    const stops = [
      storyStart + (desktopMotion ? height * .16 : -66),
      desktopMotion ? storyStart + height * 1.46 : y + secondChapter.top - 66,
      y + actions.top - 60,
    ];
    const target = stops.find((stop) => stop > y + 12) ?? 0;
    if (smoother.current) smoother.current.scrollTo(target, { duration: 1.2 });
    else window.scrollTo({ top: target, behavior: window.matchMedia(reducedMotion).matches ? "instant" : "smooth" });
  }

  const nextSectionRef = useRef(nextSection);
  useEffect(() => { nextSectionRef.current = nextSection; });

  useEffect(() => {
    const landing = landingRef.current;
    const story = storyRef.current;
    const actions = actionsRef.current;
    if (!landing || !story || !actions) return;

    let frame = 0;
    function update() {
      if (!landing || !story || !actions) return;
      frame = 0;
      const height = window.innerHeight;
      const y = window.scrollY;
      const storyBox = story.getBoundingClientRect();
      landing.style.setProperty("--screen", document.documentElement.clientWidth + "px");
      landing.dataset.scrolled = String(y > height * .35);
      landing.dataset.atEnd = String(actions.getBoundingClientRect().top < height * .55);
      landing.style.setProperty("--wordmark-lift", (-40 * clamp(y / height)).toFixed(2) + "%");
      updateStory(story, clamp(-storyBox.top / Math.max(1, storyBox.height - height)));
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(update);
    }
    function onSpace(event: KeyboardEvent) {
      if (event.code !== "Space" || event.repeat || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (document.activeElement !== document.body || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      nextSectionRef.current();
    }
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    document.addEventListener("keydown", onSpace);
    update();
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      document.removeEventListener("keydown", onSpace);
    };
  }, [landingRef, storyRef, actionsRef]);

  return nextSection;
}
