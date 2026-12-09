import { notFound } from "next/navigation";

import { SignInPage } from "@/components/ui/sign-in-flow-1";

/**
 * Standalone demo of the immersive sign-in flow.
 * Visit: http://localhost:3000/demo/signin (development only).
 */
export default function SignInDemoPage() {
  if (process.env.NODE_ENV !== "development") {
    notFound();
  }
  return (
    <div className="flex h-screen w-full items-center justify-center">
      <SignInPage />
    </div>
  );
}
