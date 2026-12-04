<#
.SYNOPSIS
Vault Studio Calendar Hub: show one Windows toast notification (Windows only).
.DESCRIPTION
Studio's server (server/calendar-hub/notify-desktop.ts) runs this script; there is no need to run it by
hand. It is started without a shell, by the absolute Windows PowerShell path, with no arguments of its
own. The title and body come from the environment variables VS_NOTIFY_TITLE and VS_NOTIFY_BODY (never
from the command line), already cleaned to one line by the server. They are XML-escaped here before
they go into the toast, so calendar text cannot change the toast's markup.
The toast is shown through the Windows PowerShell app id, which needs no app registration. If Windows
focus assist or the notification settings for Windows PowerShell are off, Windows may not show it.
The script reads nothing else and changes nothing.
#>
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2

$title = [Security.SecurityElement]::Escape([string]$env:VS_NOTIFY_TITLE)
$body = [Security.SecurityElement]::Escape([string]$env:VS_NOTIFY_BODY)
if ([string]::IsNullOrWhiteSpace($title)) { $title = 'Vault Studio' }

[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]

$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml("<toast><visual><binding template=`"ToastGeneric`"><text>$title</text><text>$body</text></binding></visual></toast>")
$toast = New-Object Windows.UI.Notifications.ToastNotification $xml
$appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)
