// Toasts are ambient UI feedback, not component state: any module
// (React or not) shows one through this singleton instead of
// receiving a toast callback through props or a host interface.
import { toast as sonnerToast } from "sonner";

export type ToastTone = "info" | "error" | "success";
export type Toast = (text: string, tone?: ToastTone) => void;

export const showToast: Toast = (text, tone = "info") => {
  const options = { duration: 3600 };
  if (tone === "error") sonnerToast.error(text, options);
  else if (tone === "success") sonnerToast.success(text, options);
  else sonnerToast(text, options);
};

/** Hook form for components; returns the same stable singleton. */
export function useToast(): Toast {
  return showToast;
}
