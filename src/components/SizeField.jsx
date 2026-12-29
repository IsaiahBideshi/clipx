import { useRef, useState } from "react";
import { Slider } from "@mui/material";
import { clamp } from "../lib/timeline.js";

export default function SizeField({ label, unit = "%", min, max, step = 1, value, onChange }) {
  const [typed, setTyped] = useState(null);
  const typingRef = useRef(null);

  return (
    <>
      <h5>
        {label}
        <span>
          <input
            type="number"
            className="size-field-number"
            min={min}
            max={max}
            step={step}
            value={typed ?? Number(value.toFixed(1))}
            aria-label={label}
            onPointerUp={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onFocus={(e) => {
              typingRef.current = {};
              e.target.select();
            }}
            onChange={(e) => {
              setTyped(e.target.value);
              if (e.target.value) {
                onChange(clamp(Number(e.target.value), min, max), typingRef.current);
              }
            }}
            onBlur={() => setTyped(null)}
            onWheel={(e) => e.target.blur()}
            onKeyDown={(e) => ["Enter", "Escape"].includes(e.key) && e.target.blur()}
          />
          {unit}
        </span>
      </h5>
      <Slider size="small" min={min} max={max} step={step} value={value} aria-label={`${label} slider`} onChange={(_event, next) => onChange(next)} />
    </>
  );
}
