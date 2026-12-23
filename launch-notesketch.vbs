Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
nodeExe = "node.exe"
If fso.FileExists(sh.ExpandEnvironmentStrings("%ProgramFiles%\nodejs\node.exe")) Then
  nodeExe = sh.ExpandEnvironmentStrings("%ProgramFiles%\nodejs\node.exe")
End If
cmd = """" & nodeExe & """ """ & dir & "\launcher.js"""
sh.Run cmd, 0, False
