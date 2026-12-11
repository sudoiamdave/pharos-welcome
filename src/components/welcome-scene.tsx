"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { staticSceneQuery, stillSource, stillWidth, type StillVariant } from "./welcome-media/clip";
import styles from "./welcome-scene.module.css";

export { welcomeSceneVideo } from "./welcome-media/clip";

type SceneState = "loading" | "ready" | "fallback" | "disabled";

export function WelcomeScene({ stageRef, onFallback }: {
  stageRef: RefObject<HTMLDivElement | null>;
  onFallback?: (fallback: boolean) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<SceneState>("loading");

  useEffect(() => {
    const media = matchMedia(staticSceneQuery);
    let generation = 0;
    let dispose: (() => void) | undefined;

    function unload() {
      generation += 1;
      dispose?.();
      dispose = undefined;
    }

    function load() {
      unload();
      onFallback?.(false);
      const stage = stageRef.current;
      const canvas = canvasRef.current;
      if (!stage || !canvas || media.matches) {
        setState("disabled");
        return;
      }
      const current = generation;
      setState("loading");
      const host = canvas.parentElement;
      if (host) {
        delete host.dataset.sceneFrame;
        delete host.dataset.sceneFrames;
      }

      function fallback() {
        if (generation !== current) return;
        unload();
        setState("fallback");
        onFallback?.(true);
      }

      void import("./welcome-media/scene").then(({ startWelcomeScene }) => {
        if (generation !== current) return;
        dispose = startWelcomeScene({ stage, canvas, onReady: () => {
          if (generation === current) setState("ready");
        }, onFailure: fallback });
      }).catch(fallback);
    }

    media.addEventListener("change", load);
    load();
    return () => {
      media.removeEventListener("change", load);
      unload();
    };
  }, [onFallback, stageRef]);

  return <div className={styles.scene} aria-hidden="true" data-scene-state={state}><canvas ref={canvasRef} /></div>;
}

export function WelcomeStill({ variant, className, fallback = false }: {
  variant: StillVariant;
  className?: string;
  fallback?: boolean;
}) {
  const [source, setSource] = useState<string>();

  useEffect(() => {
    const media = matchMedia(staticSceneQuery);
    function update() {
      setSource(media.matches || fallback ? stillSource(variant, stillWidth(innerWidth, devicePixelRatio || 1)) : undefined);
    }
    media.addEventListener("change", update);
    window.addEventListener("resize", update, { passive: true });
    update();
    return () => {
      media.removeEventListener("change", update);
      window.removeEventListener("resize", update);
    };
  }, [fallback, variant]);

  if (!source) return null;
  return <img className={className} data-welcome-still={variant} src={source} alt="" draggable={false} loading={variant === "hero" ? "eager" : "lazy"} decoding="async" />;
}
