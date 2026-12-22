import { useEffect, useState, type RefObject } from "react";

/**
 * The element a ref holds, as state. A ref never tells React it changed, so an effect keyed on the ref runs once,
 * before a clip that mounts later (once its shot has loaded) is there, and never hears from it. Keyed on this,
 * it runs again when the element mounts or is replaced.
 */
export function useRefElement<T>(ref: RefObject<T | null>): T | null {
  const [element, setElement] = useState<T | null>(null);
  // After every commit: the one that mounted the element is the one that has to notice.
  useEffect(() => {
    if (ref.current !== element) setElement(ref.current);
  });
  return element;
}
