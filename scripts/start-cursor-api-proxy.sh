#!/bin/bash
export http_proxy=http://127.0.0.1:8118
export https_proxy=http://127.0.0.1:8118
export CURSOR_BRIDGE_CHAT_ONLY_WORKSPACE=false
export CURSOR_BRIDGE_WORKSPACE=/home/xionglian
nohup npx cursor-api-proxy > cursor.log 2>&1 &
