#!/usr/bin/env bash
set -e

SCRIPT_DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
cd "$SCRIPT_DIR"

# Add Homebrew to PATH
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

echo "=========================================================="
echo " AIVE-AIVideoEnhancer (macOS)"
echo "=========================================================="

# 1. Check FFmpeg
if ! command -v ffmpeg &> /dev/null; then
    echo "❌ Error: FFmpeg not found."
    echo "Please install FFmpeg via Homebrew:"
    echo "    brew install ffmpeg"
    exit 1
fi
echo "✓ FFmpeg detected: $(ffmpeg -version | head -n 1)"

# 2. Check Python & Virtualenv
PYTHON_CMD=""
if [ -f "./venv/bin/python3" ]; then
    PYTHON_CMD="./venv/bin/python3"
elif command -v python3 &> /dev/null; then
    echo "Creating Python virtual environment in ./venv..."
    python3 -m venv venv
    PYTHON_CMD="./venv/bin/python3"
    ./venv/bin/pip install --upgrade pip
    ./venv/bin/pip install -r requirements.txt
else
    echo "❌ Error: Python 3 not found."
    exit 1
fi
echo "✓ Python environment ready: $($PYTHON_CMD --version)"

# 2b. Ensure Playwright Chromium is installed for E2E testing
if [ -f "./venv/bin/playwright" ]; then
    ./venv/bin/playwright install chromium &> /dev/null || true
fi

# 3. Check .env
if [ ! -f ".env" ]; then
    echo "Creating .env from .env.example..."
    cp .env.example .env
fi

# 4. Check / Build Frontend
if [ ! -d "frontend/dist" ]; then
    echo "Building frontend web application..."
    if command -v npm &> /dev/null; then
        cd frontend
        npm install
        npm run build
        cd ..
    else
        echo "⚠️ Warning: npm not found. Ensure frontend/dist exists."
    fi
fi
echo "✓ Frontend web application built and mounted."

# 5. Launch Backend Server
PORT=${PORT:-8765}
HOST=${HOST:-"0.0.0.0"}

echo ""
echo "🚀 Starting server at http://localhost:${PORT}"
echo "Press Ctrl+C to stop."
echo "=========================================================="

# Open browser after a brief delay
(sleep 1.5 && open "http://localhost:${PORT}") &

exec $PYTHON_CMD -m uvicorn backend.main:app --host $HOST --port $PORT --reload

