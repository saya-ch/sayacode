$env:UV_HTTP_TIMEOUT = "300"
uv run --no-sync --with pyinstaller pyinstaller packaging\entry.py --name sayacode --onedir --noconfirm --distpath packaging\build\dist --workpath packaging\build\work --specpath packaging\build --paths src --collect-data sayacode --collect-submodules sayacode --copy-metadata sayacode
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$dest = "src-tauri\resources\backend"
if (Test-Path $dest) { Remove-Item $dest -Recurse -Force }
New-Item -ItemType Directory -Force -Path $dest | Out-Null
Copy-Item -Path "packaging\build\dist\sayacode\*" -Destination $dest -Recurse -Force
