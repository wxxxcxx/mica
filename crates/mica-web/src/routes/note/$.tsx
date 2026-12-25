import { createFileRoute } from "@tanstack/react-router";

// Placeholder page component; the next batch wires the real note page here.
// The splat parameter carries the note path below "/note/".
function NotePage() {
  return null;
}

export const Route = createFileRoute("/note/$")({
  component: NotePage,
});
