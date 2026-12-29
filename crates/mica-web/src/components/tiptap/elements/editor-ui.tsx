// Shared chrome for element editor popovers (official shadcn
// controls inside; this only lays out the footer/field label).
export function EditorFooter({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-end gap-1 border-t border-border px-2 py-1.5">
      {children}
    </div>
  );
}

export function EditorFieldLabel({ children }: { children: React.ReactNode }) {
  return <span className="px-2 pt-2 text-xs text-muted-foreground">{children}</span>;
}
