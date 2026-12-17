import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import type { ReactElement } from "react";

export const TooltipProvider = TooltipPrimitive.Provider;

export function Tooltip({ label, children }: { label: string; children: ReactElement }) {
  return <TooltipPrimitive.Root>
    <TooltipPrimitive.Trigger render={children} />
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Positioner className="z-[140]" sideOffset={6}>
        <TooltipPrimitive.Popup data-slot="tooltip-popup"
          className="relative flex rounded-md border border-border bg-popover text-popover-foreground text-xs shadow-md/5">
          <div className="min-w-0 px-2 py-1" data-slot="tooltip-viewport">{label}</div>
        </TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  </TooltipPrimitive.Root>;
}
