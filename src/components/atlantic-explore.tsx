"use client";

import { ArrowLeft, ArrowRight } from "lucide-react";
import Image from "next/image";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { AtlanticScene } from "./atlantic-scene";
import { atlanticStops, type AtlanticStep } from "./atlantic-stops";
import styles from "./atlantic-explore.module.css";

type Gesture = { id: number; x: number; y: number; horizontal: boolean };

export function AtlanticExplore({ onViewStep }: { onViewStep(step: AtlanticStep): void }) {
  const headingId = useId();
  const hintId = useId();
  const hostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<AtlanticScene>(null);
  const gestureRef = useRef<Gesture>(null);
  const stopRef = useRef(0);
  const [stopIndex, setStopIndex] = useState(0);
  const [hasScene, setHasScene] = useState(false);
  const stop = atlanticStops[stopIndex];

  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let generation = 0;
    let cleanup: (() => void) | undefined;

    function unload() {
      generation += 1;
      cleanup?.();
      cleanup = undefined;
      sceneRef.current = null;
      gestureRef.current = null;
    }

    function load() {
      unload();
      setHasScene(false);
      const host = hostRef.current;
      if (!host || motion.matches) return;

      const canvas = document.createElement("canvas");
      let context: WebGL2RenderingContext | null;
      try {
        context = canvas.getContext("webgl2", { alpha: false, antialias: true });
      } catch {
        return;
      }
      if (!context) return;

      const currentGeneration = generation;
      function fallback() {
        if (generation !== currentGeneration) return;
        unload();
        setHasScene(false);
      }

      canvas.addEventListener("webglcontextlost", fallback);
      cleanup = () => {
        canvas.removeEventListener("webglcontextlost", fallback);
        sceneRef.current?.dispose();
        if (!context.isContextLost()) context.getExtension("WEBGL_lose_context")?.loseContext();
        canvas.remove();
      };

      void import("./atlantic-scene").then(({ createAtlanticScene }) => {
        if (generation !== currentGeneration) return;
        sceneRef.current = createAtlanticScene(canvas, context, host, stopRef.current, fallback);
        host.append(canvas);
        setHasScene(true);
      }).catch(fallback);
    }

    motion.addEventListener("change", load);
    load();
    return () => {
      motion.removeEventListener("change", load);
      unload();
    };
  }, []);

  function moveStop(direction: -1 | 1) {
    const total = atlanticStops.length;
    const next = (stopRef.current + direction + total) % total;
    stopRef.current = next;
    setStopIndex(next);
    sceneRef.current?.showStop(next);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    moveStop(event.key === "ArrowLeft" ? -1 : 1);
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!sceneRef.current || !event.isPrimary || event.button !== 0) return;
    gestureRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY, horizontal: false };
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const gesture = gestureRef.current;
    const scene = sceneRef.current;
    if (!gesture || !scene || gesture.id !== event.pointerId) return;
    const x = event.clientX - gesture.x;
    if (!gesture.horizontal) {
      const y = Math.abs(event.clientY - gesture.y);
      if (y > 8 && y > Math.abs(x)) gestureRef.current = null;
      if (!gestureRef.current || Math.abs(x) < 8) return;
      gestureRef.current = { ...gesture, horizontal: true };
      event.currentTarget.setPointerCapture(event.pointerId);
      scene.beginDrag();
    }
    scene.drag(x / event.currentTarget.clientWidth);
  }

  function endDrag(event: PointerEvent<HTMLDivElement>, canceled = false) {
    const gesture = gestureRef.current;
    if (!gesture || gesture.id !== event.pointerId) return;
    gestureRef.current = null;
    if (!gesture.horizontal) return;

    const x = event.clientX - gesture.x;
    if (canceled || Math.abs(x) < 44) sceneRef.current?.showStop(stopRef.current);
    else moveStop(x > 0 ? -1 : 1);
  }

  return (
    <section className={styles.gallery} aria-labelledby={headingId}>
      <header className={styles.heading}>
        <h2 id={headingId}>Atlantic passage</h2>
        <p id={hintId}>{hasScene ? "Drag or use the arrow keys to explore." : "Focus the gallery view and use the arrow keys to explore."}</p>
      </header>

      <div
        aria-describedby={hintId}
        aria-label="Gallery view"
        className={styles.viewport}
        data-interactive={hasScene}
        role="group"
        tabIndex={0}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={(event) => endDrag(event, true)}
        onLostPointerCapture={(event) => endDrag(event, true)}
        onPointerLeave={(event) => { if (!gestureRef.current?.horizontal) endDrag(event, true); }}
      >
        {!hasScene && (
          <div className={styles.poster}>
            <Image src="/atlantic-swell.jpg" alt="Atlantic swell breaking on the coast" width={1500} height={1280} unoptimized draggable={false} />
          </div>
        )}
        <div className={styles.canvasHost} ref={hostRef} aria-hidden="true" />
      </div>

      <div className={styles.station}>
        <div className={styles.stationCopy} aria-live="polite" aria-atomic="true">
          <div className={styles.stopHeading}>
            <span aria-label={`Stop ${stopIndex + 1} of ${atlanticStops.length}`}>{stopIndex + 1} / {atlanticStops.length}</span>
            <h3>{stop.title}</h3>
          </div>
          <p>{stop.description}</p>
        </div>
        <div className={styles.controls}>
          <button type="button" onClick={() => moveStop(-1)} aria-label="Previous stop">
            <ArrowLeft size={17} aria-hidden="true" /> Previous
          </button>
          <button type="button" onClick={() => moveStop(1)} aria-label="Next stop">
            Next <ArrowRight size={17} aria-hidden="true" />
          </button>
          <button className={styles.viewStep} type="button" onClick={() => onViewStep(stop.id)}>
            View step <ArrowRight size={17} aria-hidden="true" />
          </button>
        </div>
      </div>
    </section>
  );
}
