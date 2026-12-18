import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { createVolume, MAT_GLASS } from "../../src/index.js";
import { SpriteStack, useFlipbook } from "../../src/react.js";

const mk = (h: number, eye: [number, number, number]) => createVolume(10, 8, 16, { name: "bot" })
  .fillBox(2, 2, 0, 7, 5, h, [236, 180, 60]).fillBox(3, 0, h - 2, 3, 0, h - 1, eye, MAT_GLASS, true).build({ normals: true });
const frames = [mk(10, [80, 230, 255]), mk(12, [80, 230, 255]), mk(14, [255, 120, 80])];

function App() {
  const [shading, setShading] = useState<"warm" | "noir">("warm");
  const { flipbook } = useFlipbook(frames[0]);
  (window as unknown as { __setShading: typeof setShading }).__setShading = setShading;
  return (
    <div style={{ display: "flex", gap: 24 }}>
      <SpriteStack id="a" src={frames[1]} scale={5} shading={shading} ao glow autoSpin={0.5} interactive background="#16182a" />
      <SpriteStack id="b" frames={flipbook} scale={5} background="#16182a" />
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
