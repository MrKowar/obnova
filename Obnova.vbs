' Obnova launcher: starts the local server hidden and opens the app window
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = dir
sh.Run "cmd /c node """ & dir & "\server\server.js"" > """ & dir & "\data\server.log"" 2>&1", 0, False
WScript.Sleep 900
url = "http://localhost:5577"
On Error Resume Next
sh.Run "msedge --app=" & url & " --window-size=1280,820", 1, False
If Err.Number <> 0 Then
  Err.Clear
  sh.Run "chrome --app=" & url, 1, False
  If Err.Number <> 0 Then sh.Run url, 1, False
End If
