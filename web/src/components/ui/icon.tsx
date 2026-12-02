// Render static SVG geometry through React's explicit attribute handling.
import { ICON_PATHS } from "@/lib/nav";
import { cn } from "@/lib/ui";

interface IconProps {
  name: keyof typeof ICON_PATHS | string;
  size?: number;
  className?: string;
}

export function Icon({ name, size = 16, className }: IconProps) {
  const shapes = Object.hasOwn(ICON_PATHS, name) ? ICON_PATHS[name] : [];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn("shrink-0", className)}
    >
      {shapes.map((shape, index) => {
        switch (shape.tag) {
          case "path":
            return <path key={index} d={shape.d} />;
          case "circle":
            return <circle key={index} cx={shape.cx} cy={shape.cy} r={shape.r} />;
          case "rect":
            return <rect key={index} x={shape.x} y={shape.y} width={shape.width} height={shape.height} rx={shape.rx} />;
          default:
            return null;
        }
      })}
    </svg>
  );
}
