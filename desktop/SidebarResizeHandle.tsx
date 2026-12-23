import { useRef } from "react";
import { GripVertical } from "lucide-react";

export default function SidebarResizeHandle({
  side,
  label,
  width,
  min,
  max,
  resize,
  onCommit,
}: {
  side: "left" | "right";
  label: string;
  width: number;
  min: number;
  max: number;
  resize: (width: number) => void;
  onCommit?: () => void;
}) {
  const drag = useRef<{ pointer: number; x: number; width: number }>();
  const direction = side === "left" ? 1 : -1;

  const pending = useRef(false);

  function update(value: number) {
    pending.current = true;
    resize(Math.round(Math.min(max, Math.max(min, value))));
  }

  function commit() {
    if (!pending.current) return;
    pending.current = false;
    onCommit?.();
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      tabIndex={0}
      className="group relative z-20 w-px shrink-0 cursor-col-resize touch-none outline-none after:absolute after:inset-y-0 after:-left-1.5 after:w-3 hover:bg-blue-500 focus-visible:bg-blue-500"
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointer: event.pointerId, x: event.clientX, width };
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (start?.pointer === event.pointerId) update(start.width + direction * (event.clientX - start.x));
      }}
      onPointerUp={(event) => {
        if (drag.current?.pointer === event.pointerId) commit();
      }}
      onLostPointerCapture={() => {
        drag.current = undefined;
        commit();
      }}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          update(width + direction * (event.key === "ArrowRight" ? 16 : -16));
          commit();
        } else if (event.key === "Home" || event.key === "End") {
          event.preventDefault();
          update(event.key === "Home" ? min : max);
          commit();
        }
      }}
    >
      <GripVertical
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-1/2 h-5 w-3 -translate-x-1/2 -translate-y-1/2 rounded border bg-background text-muted-foreground"
      />
    </div>
  );
}
