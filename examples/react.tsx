import { useRef } from "react";
import { SpriteStack, type SpriteStackHandle } from "ply2d/react";
import "ply2d/style.css";

export function HeroCar() {
  const ref = useRef<SpriteStackHandle>(null);

  return (
    <div>
      <SpriteStack
        ref={ref}
        src="/sprites/f1-monaco_slices.png"
        slices={14}
        maps={{ emissive: "/sprites/f1-monaco_emissive.png" }}
        scale={6}
        interactive={{ light: true, shatter: true }}
        autoSpin={0.4}
        aria-label="Spinning pixel-art race car"
      />
      <button type="button" onClick={() => ref.current?.explode()}>
        Explode slices
      </button>
    </div>
  );
}
