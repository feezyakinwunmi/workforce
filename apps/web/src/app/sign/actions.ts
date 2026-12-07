"use server";

/**
 * Workbase Sign server actions: only for SAVED signatures (the documents never reach us).
 * Every call uses the visitor's own login, so RLS (owner only) applies to every read and write.
 */
import { getMeetUser } from "@/lib/meet/server";

export type SavedSignature = { id: string; kind: "signature" | "initials"; image: string };

/** Save a drawn/typed/uploaded signature (a transparent PNG data URL). */
export async function saveSignature(kind: "signature" | "initials", image: string): Promise<{ ok: true; saved: SavedSignature } | { ok: false; error: string }> {
  const { supabase, user } = await getMeetUser();
  if (!user) return { ok: false, error: "Sign in to save your signature for next time." };

  // Only small PNG data URLs (the database checks this too).
  if (kind !== "signature" && kind !== "initials") return { ok: false, error: "Unknown kind." };
  if (typeof image !== "string" || !image.startsWith("data:image/png;base64,") || image.length > 200_000) {
    return { ok: false, error: "That signature picture is too large. Try again with a smaller one." };
  }

  const { data, error } = await supabase.from("sign_signatures").insert({ kind, image }).select("id, kind, image").single();
  if (error) {
    if (/going too fast/i.test(error.message)) return { ok: false, error: "You've saved a lot of signatures in the last hour. Try again later." };
    return { ok: false, error: error.message.replace(/^.*?:\s*/, "") || "Couldn't save it." };
  }
  return { ok: true, saved: data as SavedSignature };
}

/** Delete one of my saved signatures (RLS makes sure it is mine). */
export async function deleteSignature(id: string): Promise<{ ok: boolean }> {
  const { supabase, user } = await getMeetUser();
  if (!user || !/^[0-9a-f-]{36}$/i.test(id)) return { ok: false };
  const { error } = await supabase.from("sign_signatures").delete().eq("id", id);
  return { ok: !error };
}
