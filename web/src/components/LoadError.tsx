export function LoadError({ message, onRetry }: { message: string | undefined; onRetry: () => void }) {
  if (!message) return null;
  return (
    <div role="alert" className="vs-brief-warn" data-testid="load-error">
      Could not refresh this view. Previously loaded data may be out of date. {message}{" "}
      <button type="button" className="vs-btn" onClick={onRetry}>Retry</button>
    </div>
  );
}
