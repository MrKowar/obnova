' Starts only the Obnova sync server, hidden (for Windows autostart)
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
sh.CurrentDirectory = dir
sh.Run "node """ & dir & "\server\server.js""", 0, False
