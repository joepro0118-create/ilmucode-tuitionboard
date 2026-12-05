import type { SupabaseClient } from "@supabase/supabase-js";
import { isBoardOp, type BoardOp } from "@/lib/board-types";

const PAGE_SIZE = 1000;
const MAX_PAGES = 20;

/**
 * Fetch all persisted ops for a room in deterministic order, paginating past
 * PostgREST's 1,000-row per-request cap so long sessions never truncate on
 * refresh or late join.
 */
export async function fetchAllBoardOps(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: SupabaseClient<any, any, any>,
  roomId: string
): Promise<{ ops: BoardOp[]; error: unknown }> {
  const ops: BoardOp[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const from = page * PAGE_SIZE;
    const to = from + PAGE_SIZE - 1;
    const { data, error } = await supabase
      .from("board_strokes")
      .select("data")
      .eq("room_id", roomId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to);

    if (error) {
      return { ops, error };
    }

    const rows = data ?? [];
    for (const row of rows) {
      if (isBoardOp(row.data)) {
        ops.push(row.data);
      }
    }

    if (rows.length < PAGE_SIZE) {
      break;
    }
  }
  return { ops, error: null };
}
