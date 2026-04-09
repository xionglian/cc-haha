import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "http://127.0.0.1:8765/v1",
  apiKey: process.env.CURSOR_BRIDGE_API_KEY || "unused",
});

// 1. Test: list models
console.log("=== 1. List models ===");
try {
  const models = await client.models.list();
  console.log(`  ✅ Success — ${models.data.length} models available`);
  console.log("  Sample models:");
  for (const m of models.data.slice(0, 100)) {
    console.log(`    - ${m.id} (${m.name})`);
  }
} catch (e) {
  console.log(`  ❌ Failed: ${e.message}`);
}

// 2. Test: chat completion (non-streaming)
console.log("\n=== 2. Chat completion (non-streaming) ===");
try {
  const t0 = Date.now();
  const completion = await client.chat.completions.create({
    model: "auto",
    messages: [{ role: "user", content: "Say hello in one sentence." }],
    max_tokens: 100,
  });
  const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
  console.log(`  ✅ Success (${elapsed}s)`);
  console.log(`  Response: ${completion.choices[0].message.content}`);
  console.log(`  Usage: ${JSON.stringify(completion.usage)}`);
} catch (e) {
  console.log(`  ❌ Failed: ${e.message}`);
  if (e.error) console.log(`  Error detail: ${JSON.stringify(e.error)}`);
}

// 3. Test: chat completion (streaming)
console.log("\n=== 3. Chat completion (streaming) ===");
try {
  const t0 = Date.now();
  const stream = await client.chat.completions.create({
    model: "auto",
    messages: [{ role: "user", content: "Count from 1 to 5." }],
    max_tokens: 100,
    stream: true,
  });
  let fullContent = "";
  let chunks = 0;
  for await (const chunk of stream) {
    const delta = chunk.choices?.[0]?.delta?.content || "";
    fullContent += delta;
    chunks++;
  }
  const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
  if (fullContent) {
    console.log(`  ✅ Success (${elapsed}s, ${chunks} chunks)`);
    console.log(`  Response: ${fullContent}`);
  } else {
    console.log(`  ⚠️  Stream returned 200 but no content (${chunks} empty chunks)`);
    console.log("  Likely cause: no Cursor account logged in.");
    console.log("  Fix: run `npx cursor-api-proxy login <name>` first.");
  }
} catch (e) {
  console.log(`  ❌ Failed: ${e.message}`);
  if (e.error) console.log(`  Error detail: ${JSON.stringify(e.error)}`);
}

console.log("\n=== Summary ===");
console.log("Proxy is running at http://127.0.0.1:8765/v1");
console.log("If completions fail, you likely need to log in:");
console.log("  npx cursor-api-proxy login myaccount");
