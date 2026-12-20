' Starts the engine with no window. It runs the desk, Copy Bot and alerts, and restarts each after a crash.
' Put a shortcut to it in the Windows Startup folder to run it at login; delete the shortcut
' to turn auto-start off.
' Page: http://localhost:8124   Log: trading-desk\data\live.log
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
shell.CurrentDirectory = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
' Only the engine: a second desk started here held data\live.log, so the real desk ran without a log.
' An engine already running, or the desktop app's own, finds every port taken and ends by itself.
' Log: trading-desk\data\engine.log
shell.Run "cmd /c """"C:\Program Files\nodejs\node.exe"" scripts\engine.js >> data\engine.log 2>&1""", 0, False
