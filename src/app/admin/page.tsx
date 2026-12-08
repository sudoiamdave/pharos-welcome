import type { Metadata } from "next";
import { AdminConsole } from "../../components/admin-console";

export const metadata: Metadata = { title: "Sponsor console" };

export default function AdminPage() {
  return <AdminConsole />;
}
