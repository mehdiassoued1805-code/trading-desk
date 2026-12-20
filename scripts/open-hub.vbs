' The Trading Hub button: starts whatever isn't running, then opens the hub.
' Paper only. The desktop shortcut points here.
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName)) & "\"

Function Up(url)
  On Error Resume Next
  Up = False
  Set http = CreateObject("MSXML2.ServerXMLHTTP")
  http.setTimeouts 1000, 1000, 2000, 2000
  http.open "GET", url, False
  http.send
  If Err.Number = 0 Then Up = (http.status = 200)
  On Error GoTo 0
End Function

If Not Up("http://127.0.0.1:8124/health.json") Then shell.Run "wscript """ & root & "scripts\start-live.vbs""", 0, False

For i = 1 To 20
  If Up("http://127.0.0.1:8124/health.json") Then Exit For
  WScript.Sleep 1000
Next
shell.Run "http://localhost:8124/hub"
