import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";

import { Modal, type ModalProps } from "react-native";

// RN Web leaves aria-modal on a covered dialog after removing its role.
// Hide that parent accessibility surface without unmounting its drafts or children.
const CoverParent = createContext<(() => () => void) | undefined>(undefined);

export function ScopedModal({ visible = true, ...props }: ModalProps) {
  const coverParent = useContext(CoverParent);
  const [covers, setCovers] = useState(0);
  const cover = useCallback(() => {
    setCovers((count) => count + 1);
    return () => {
      setCovers((count) => count - 1);
    };
  }, []);
  useEffect(
    () => (visible ? coverParent?.() : undefined),
    [coverParent, visible],
  );
  const covered = covers > 0;
  return (
    <CoverParent.Provider value={cover}>
      <Modal
        {...props}
        accessibilityElementsHidden={
          covered || props.accessibilityElementsHidden
        }
        aria-hidden={covered || props["aria-hidden"]}
        importantForAccessibility={
          covered ? "no-hide-descendants" : props.importantForAccessibility
        }
        visible={visible}
      />
    </CoverParent.Provider>
  );
}
