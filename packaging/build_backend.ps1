$env:UV_HTTP_TIMEOUT = "300"
uv run --with pyinstaller pyinstaller packaging\entry.py --name sayacode --onefile --noconfirm --distpath packaging\build\dist --workpath packaging\build\work --specpath packaging\build --paths src --collect-data sayacode --collect-submodules sayacode --copy-metadata sayacode
