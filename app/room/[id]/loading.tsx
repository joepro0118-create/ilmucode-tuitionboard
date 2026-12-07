export default function RoomLoading() {
  return (
    <main className="room-dotted-bg flex h-dvh w-screen items-center justify-center overflow-hidden text-[#3A2F2A]">
      <div className="floating-panel flex items-center gap-3 rounded-2xl px-5 py-3.5">
        <span
          className="h-4 w-4 animate-spin rounded-full border-2 border-[#EADFD3] border-t-[#B5532F]"
          aria-hidden="true"
        />
        <span className="text-sm font-bold text-[#3A2F2A]">
          Opening room...
        </span>
      </div>
    </main>
  );
}
