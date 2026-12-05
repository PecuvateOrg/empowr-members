import type { Metadata } from "next";
import { PrivateRegisterView } from "@/components/admin/PrivateRegisterView";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Private booking check-in — Empowr" };

export default async function PrivateCheckinPage({ params }: { params: Promise<{ id: string }> }) {
  return <PrivateRegisterView id={(await params).id} />;
}
