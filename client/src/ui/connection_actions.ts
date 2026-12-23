export type ConnectionActionsMode = 'hidden' | 'retrying' | 'failed';

export interface ConnectionActions {
  element: HTMLDivElement;
  setMode: (mode: ConnectionActionsMode) => void;
}

/** Buttons shown in the status overlay while the game has no connection. */
export const createConnectionActions = (
  doc: Document,
  host: HTMLElement,
  { onRetry, onLeave }: { onRetry: () => void; onLeave: () => void }
): ConnectionActions => {
  const element = doc.createElement('div');
  element.className = 'status-actions';

  const createButton = (label: string, onClick: () => void) => {
    const button = doc.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', onClick);
    element.append(button);
    return button;
  };
  const retryButton = createButton('Try again', onRetry);
  createButton('Back to menu', onLeave);
  host.append(element);

  const setMode = (mode: ConnectionActionsMode) => {
    element.hidden = mode === 'hidden';
    retryButton.hidden = mode !== 'failed';
  };
  setMode('hidden');

  return { element, setMode };
};
