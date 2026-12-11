"use client";

import { ArrowLeft, ArrowRight, ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import styles from "./welcome-landing.module.css";

type Drag = { id: number; x: number; scroll: number; moved: boolean };

export function WelcomeActions({ showPlayground }: { showPlayground: boolean }) {
  const track = useRef<HTMLUListElement>(null);
  const progress = useRef<HTMLDivElement>(null);
  const gesture = useRef<Drag>(null);
  const suppressClick = useRef(false);
  const interacted = useRef(false);
  const [ends, setEnds] = useState({ start: true, end: false });

  function pause() {
    interacted.current = true;
  }

  function measure() {
    const node = track.current;
    if (!node || !progress.current || !node.scrollWidth) return;
    const limit = node.scrollWidth - node.clientWidth;
    const start = node.scrollLeft < 2;
    const end = node.scrollLeft > limit - 2;
    setEnds((previous) => previous.start === start && previous.end === end ? previous : { start, end });
    progress.current.style.transform = "scaleX(" + Math.min(1, (node.clientWidth + node.scrollLeft) / node.scrollWidth) + ")";
  }

  useEffect(() => {
    const node = track.current;
    if (!node) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let previous = 0;
    let playhead = node.scrollLeft;
    let direction = 1;
    let visible = false;

    function drift(time: number) {
      if (!node || interacted.current || motion.matches || !visible || document.hidden) return;
      const dt = previous ? Math.min(40, time - previous) : 0;
      previous = time;
      const end = node.scrollWidth - node.clientWidth;
      if (end > 0) {
        playhead = Math.max(0, Math.min(end, playhead + dt * .03 * direction));
        if (playhead === 0) direction = 1;
        if (playhead === end) direction = -1;
        node.scrollLeft = playhead;
      }
      frame = requestAnimationFrame(drift);
    }

    function update() {
      cancelAnimationFrame(frame);
      previous = 0;
      if (node) playhead = node.scrollLeft;
      if (!motion.matches && visible && !interacted.current && !document.hidden) frame = requestAnimationFrame(drift);
    }

    const visibility = new IntersectionObserver(([entry]) => {
      visible = !!entry?.isIntersecting;
      update();
    }, { threshold: .5 });
    const resize = new ResizeObserver(measure);
    visibility.observe(node);
    resize.observe(node);
    document.addEventListener("visibilitychange", update);
    motion.addEventListener("change", update);
    measure();
    return () => {
      document.removeEventListener("visibilitychange", update);
      motion.removeEventListener("change", update);
      cancelAnimationFrame(frame);
      resize.disconnect();
      visibility.disconnect();
    };
  }, []);

  function slide(direction: -1 | 1) {
    pause();
    const node = track.current;
    const card = node?.firstElementChild;
    if (!node || !card) return;
    const gap = Number.parseFloat(getComputedStyle(node).columnGap) || 0;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    node.scrollBy({ left: (card.getBoundingClientRect().width + gap) * direction, behavior: motion ? "instant" : "smooth" });
  }

  function startDrag(event: PointerEvent<HTMLUListElement>) {
    pause();
    suppressClick.current = false;
    if (event.pointerType !== "mouse" || event.button !== 0) return;
    gesture.current = { id: event.pointerId, x: event.clientX, scroll: event.currentTarget.scrollLeft, moved: false };
  }

  function moveDrag(event: PointerEvent<HTMLUListElement>) {
    const drag = gesture.current;
    if (!drag || drag.id !== event.pointerId) return;
    const delta = event.clientX - drag.x;
    if (!drag.moved && Math.abs(delta) < 6) return;
    if (!drag.moved) {
      gesture.current = { ...drag, moved: true };
      event.currentTarget.setPointerCapture(event.pointerId);
      event.currentTarget.dataset.dragging = "true";
      suppressClick.current = true;
    }
    event.currentTarget.scrollLeft = drag.scroll - delta;
  }

  function stopDrag(event: PointerEvent<HTMLUListElement>) {
    if (gesture.current?.id !== event.pointerId) return;
    gesture.current = null;
    delete event.currentTarget.dataset.dragging;
  }

  const paths = [
    { name: "Connect a wallet", kind: "Connect", href: "/demo#guide-connect" },
    { name: "Prepare on Atlantic", kind: "Activate", href: "/demo#guide-prepare" },
    { name: "Register on-chain", kind: "Register", href: "/demo#guide-register" },
    showPlayground
      ? { name: "Run a contract test", kind: "Test", href: "/demo#guide-test" }
      : { name: "Claim a welcome badge", kind: "Claim", href: "/demo#guide-register" },
    { name: "Inspect the receipt", kind: "Verify", href: showPlayground ? "/demo#guide-verify" : "/demo#finalized-registration" },
    { name: "Sponsor console", kind: "Manage", href: "/admin" },
  ];

  return (
    <>
      <div className={styles.actionsHead}>
        <h2 id="onboarding-heading" tabIndex={-1}>Your first actions</h2>
        <div className={styles.trackControls}>
          <button type="button" className={styles.roundButton} aria-label="Previous actions" aria-controls="welcome-actions" disabled={ends.start} onClick={() => slide(-1)}>
            <ArrowLeft aria-hidden="true" />
          </button>
          <button type="button" className={styles.roundButton} aria-label="Next actions" aria-controls="welcome-actions" disabled={ends.end} onClick={() => slide(1)}>
            <ArrowRight aria-hidden="true" />
          </button>
        </div>
      </div>
      <ul
        id="welcome-actions" className={styles.track} ref={track}
        onScroll={measure} onFocusCapture={pause} onWheel={pause}
        onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={stopDrag} onPointerCancel={stopDrag}
        onPointerLeave={(event) => { if (!gesture.current?.moved) stopDrag(event); }}
        onLostPointerCapture={stopDrag}
        onClickCapture={(event) => {
          if (!suppressClick.current || event.detail === 0) return;
          suppressClick.current = false;
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        {paths.map(({ name, kind, href }, index) => (
          <li className={styles.actionCard} key={name}>
            <Link href={href} aria-label={name} prefetch={false} draggable={false}>
              <div className={styles.cardArt} data-cell={index} aria-hidden="true" />
              <div className={styles.cardText}>
                <span><small>{kind}</small><strong>{name}</strong></span>
                <ArrowUpRight size={18} aria-hidden="true" />
              </div>
            </Link>
          </li>
        ))}
      </ul>
      <div className={styles.trackProgress} aria-hidden="true"><div ref={progress} /></div>
    </>
  );
}
