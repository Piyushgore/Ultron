import { UltronNav } from "@/components/UltronNav";
import { VoipCallPanel } from "@/components/VoipCallPanel";

export default function CallPage() {
  return (
    <div className="min-h-screen flex flex-col bg-[#030306] text-white">
      <UltronNav />
      <main className="mx-auto w-full max-w-4xl flex-1 px-3 py-4 sm:px-6">
        <VoipCallPanel />
      </main>
    </div>
  );
}
