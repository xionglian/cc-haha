#!/usr/bin/env bash
# 在仓库根目录启动 LiteLLM 代理（使用 .venv）
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

VENV_PY="$ROOT/.venv/bin/python"
LITELLM="$ROOT/.venv/bin/litellm"
CONFIG="${LITELLM_CONFIG:-$ROOT/litellm_config.yaml}"
PORT="${LITELLM_PORT:-4000}"

if [[ ! -x "$LITELLM" ]]; then
  echo "未找到 .venv 中的 litellm。请先创建虚拟环境并安装依赖："
  echo ""
  echo "  cd \"$ROOT\""
  echo "  python3 -m venv .venv"
  echo "  .venv/bin/pip install -U pip setuptools wheel"
  echo "  .venv/bin/pip install 'litellm[proxy]'"
  echo ""
  exit 1
fi

if [[ ! -f "$CONFIG" ]]; then
  echo "找不到配置文件: $CONFIG"
  exit 1
fi

# 按 litellm_config.yaml 里用到的提供商检查环境变量（可用 LITELLM_SKIP_KEY_CHECK=1 跳过）
if [[ -z "${LITELLM_SKIP_KEY_CHECK:-}" ]]; then
  need_key=0
  # 走本机 cursor-api-proxy（8765）时与 test-local-model.mjs 相同，用 CURSOR_BRIDGE_API_KEY（可为 unused）
  if grep -qE 'model:\s*openai/' "$CONFIG" && grep -qE ':8765|127\.0\.0\.1:8765' "$CONFIG"; then
    if [[ -z "${CURSOR_BRIDGE_API_KEY:-}" ]]; then
      need_key=1
      echo "配置指向本机 :8765（cursor-api-proxy），未设置 CURSOR_BRIDGE_API_KEY。"
      echo ""
      echo "  与 scripts/test-local-model.mjs 一致，可先设占位："
      echo ""
      echo "       export CURSOR_BRIDGE_API_KEY='unused'"
      echo ""
      echo "  或写入 .env 后：  set -a && source .env && set +a"
      echo ""
      echo "  另请确保代理已启动（例如 npx cursor-api-proxy … 监听 127.0.0.1:8765）。"
      echo ""
    fi
  elif grep -qE 'model:\s*openai/' "$CONFIG" && [[ -z "${OPENAI_API_KEY:-}" ]]; then
    need_key=1
    echo "未设置 OPENAI_API_KEY。"
    echo ""
    echo "  1. 打开 https://platform.openai.com/api-keys 创建 API Key"
    echo "  2. 在本终端执行（不要把 key 写进 git 跟踪的文件）："
    echo ""
    echo "       export OPENAI_API_KEY='sk-...'"
    echo ""
    echo "  或把上面一行写入 .env，然后："
    echo ""
    echo "       set -a && source .env && set +a"
    echo ""
  fi
  if grep -qE 'model:\s*deepseek/' "$CONFIG" && [[ -z "${DEEPSEEK_API_KEY:-}" ]]; then
    need_key=1
    echo "未设置 DEEPSEEK_API_KEY。"
    echo ""
    echo "  1. 打开 https://platform.deepseek.com/ 获取 API Key"
    echo "  2. 执行: export DEEPSEEK_API_KEY='sk-...'"
    echo ""
  fi
  if [[ "$need_key" -eq 1 ]]; then
    echo "若改用 Ollama 等无需上述 Key 的模型，请编辑 $CONFIG，或设置 LITELLM_SKIP_KEY_CHECK=1 自行负责。"
    exit 1
  fi
fi

# LiteLLM 在 import 时读取 litellm.use_chat_completions_url_for_anthropic_messages；
# yaml 里 environment_variables 生效较晚，无法切换该开关，故在启动前 export。
if grep -qE ':8765|127\.0\.0\.1:8765' "$CONFIG"; then
  export LITELLM_USE_CHAT_COMPLETIONS_URL_FOR_ANTHROPIC_MESSAGES="${LITELLM_USE_CHAT_COMPLETIONS_URL_FOR_ANTHROPIC_MESSAGES:-true}"
fi

echo "启动 LiteLLM: $CONFIG  端口 $PORT"
exec "$LITELLM" --config "$CONFIG" --port "$PORT"
