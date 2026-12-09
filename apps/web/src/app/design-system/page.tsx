import { notFound } from "next/navigation";

import DesignSystemDemo from "./design-system-demo";

// Internal component showcase: only served in local development.
export default function DesignSystemPage() {
  if (process.env.NODE_ENV !== "development") {
    notFound();
  }
  return <DesignSystemDemo />;
}
