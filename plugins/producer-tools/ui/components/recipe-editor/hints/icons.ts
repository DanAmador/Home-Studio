import { ArrowDownToLine, CircleDot, Dot, Flag, LogIn, LogOut, MoveRight, Sparkles, Star, Swords, Target, Zap, type LucideIcon } from "lucide-react";

/** The Lucide icons an event rule or a producer module may name, by their Lucide names. Unknown names draw a dot. */
const ICONS: Record<string, LucideIcon> = {
  "arrow-down-to-line": ArrowDownToLine,
  "circle-dot": CircleDot,
  flag: Flag,
  "log-in": LogIn,
  "log-out": LogOut,
  "move-right": MoveRight,
  sparkles: Sparkles,
  star: Star,
  swords: Swords,
  target: Target,
  zap: Zap,
};

export const eventIcon = (name: string | undefined): LucideIcon => (name ? ICONS[name] : undefined) ?? Dot;
