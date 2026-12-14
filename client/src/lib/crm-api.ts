import { supabase } from "./supabase";
export async function crm(
  path: string,
  method = "GET",
  body?: unknown,
  idempotencyKey?: string,
) {
  const { data } = await supabase.auth.getSession();
  const form =
    typeof FormData !== "undefined" && body instanceof FormData
      ? body
      : undefined;
  const response = await fetch("/api/" + path, {
    method,
    headers: {
      ...(form ? {} : { "Content-Type": "application/json" }),
      ...(data.session
        ? { Authorization: "Bearer " + data.session.access_token }
        : {}),
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
    },
    body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const result = await response.json();
  if (!response.ok)
    throw Object.assign(
      new Error(result.error || "Unable to complete this request."),
      { status: response.status },
    );
  return result;
}
