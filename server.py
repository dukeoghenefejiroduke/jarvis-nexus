import os
import subprocess
import sys

# V.I.S.I.O.N. Mindscape Python-to-Node compatibility bridge for Render
def main():
    root_dir = os.path.dirname(os.path.abspath(__file__))
    os.chdir(root_dir)

    # Ensure Node.js dependencies and TypeScript build exist
    if not os.path.exists(os.path.join(root_dir, "node_modules")):
        print("Installing Node.js dependencies via npm install...")
        subprocess.run(["npm", "install"], check=True)

    if not os.path.exists(os.path.join(root_dir, "dist", "server.js")):
        print("Building TypeScript server via npm run build...")
        subprocess.run(["npm", "run", "build"], check=True)

    port = os.environ.get("PORT", "3000")
    print(f"Starting V.I.S.I.O.N. Mindscape on port {port}...")
    cmd = ["node", "dist/server.js"]
    sys.exit(subprocess.call(cmd))

if __name__ == "__main__":
    main()
