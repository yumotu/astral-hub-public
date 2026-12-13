import { createContext, type RefObject } from 'react';

// A body portal is inert behind a native modal. Keep its previews in the same top layer.
export const DialogHost = createContext<RefObject<HTMLDialogElement | null> | null>(null);
