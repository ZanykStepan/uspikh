import { useEffect, useId, useRef } from "react";
import { X } from "lucide-react";
export default function Modal({ title, children, onClose, busy = false, className = "", required = false }) {
  const ref = useRef();
  const titleId = useId();
  useEffect(() => {
    const previous = document.activeElement;
    const dialog = ref.current;
    dialog.showModal();
    return () => {
      dialog.close();
      previous?.focus();
    };
  }, []);
  return (
    <dialog
      className={className}
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy && !required) onClose();
      }}
      // Браузер може закрити вікно повторним Escape: обов’язкове вікно відкривається знову.
      onClose={() => required && ref.current && !ref.current.open && ref.current.showModal()}
      aria-labelledby={titleId}
    >
      <header className="modal-heading">
        <h2 id={titleId}>{title}</h2>
        {!required && (
          <button className="icon-button" aria-label="Закрити" disabled={busy} onClick={onClose}>
            <X size={20} />
          </button>
        )}
      </header>
      {children}
    </dialog>
  );
}
