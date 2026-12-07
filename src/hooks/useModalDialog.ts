import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function useModalDialog(
  isOpen: boolean,
  onClose: () => void,
  containerRef: RefObject<HTMLElement | null>,
  initialFocusRef?: RefObject<HTMLElement | null>
) {
  const triggerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Track the last focused/activated element while closed so React autoFocus
  // on mount does not overwrite the trigger element before useEffect runs.
  useEffect(() => {
    if (isOpen) return;

    const recordFocus = (event: FocusEvent) => {
      if (
        event.target instanceof HTMLElement &&
        !containerRef.current?.contains(event.target) &&
        !event.target.closest('[role="dialog"], [role="alertdialog"]')
      ) {
        triggerRef.current = event.target;
      }
    };

    const recordPointer = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const interactive = target?.closest<HTMLElement>(FOCUSABLE_SELECTOR);
      if (
        interactive &&
        !containerRef.current?.contains(interactive) &&
        !interactive.closest('[role="dialog"], [role="alertdialog"]')
      ) {
        triggerRef.current = interactive;
      }
    };

    document.addEventListener('focusin', recordFocus, true);
    document.addEventListener('pointerdown', recordPointer, true);
    return () => {
      document.removeEventListener('focusin', recordFocus, true);
      document.removeEventListener('pointerdown', recordPointer, true);
    };
  }, [isOpen, containerRef]);

  useEffect(() => {
    if (!isOpen) {
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        triggerRef.current?.focus();
      }
      return;
    }

    wasOpenRef.current = true;
    if (!triggerRef.current && document.activeElement instanceof HTMLElement) {
      const container = containerRef.current;
      if (!container || !container.contains(document.activeElement)) {
        triggerRef.current = document.activeElement;
      }
    }

    const focusTimer = window.setTimeout(() => {
      if (initialFocusRef?.current) {
        initialFocusRef.current.focus();
        return;
      }
      const container = containerRef.current;
      if (!container) return;
      const firstFocusable = container.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      if (firstFocusable) {
        firstFocusable.focus();
      } else {
        container.focus();
      }
    }, 0);

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }

      if (event.key !== 'Tab') return;
      const container = containerRef.current;
      if (!container) return;

      const focusables = Array.from(
        container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
      ).filter((el) => el.offsetParent !== null || el === document.activeElement);

      if (focusables.length === 0) {
        event.preventDefault();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];

      if (event.shiftKey) {
        if (document.activeElement === first || !container.contains(document.activeElement)) {
          event.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last || !container.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener('keydown', handleKeyDown);

    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, containerRef, initialFocusRef]);
}
