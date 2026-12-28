using System;
using System.IO;
using System.Drawing;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Diagnostics;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using Microsoft.Win32;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Web.WebView2.Core;

[assembly: System.Reflection.AssemblyVersion("2.0.0.0")]
[assembly: System.Reflection.AssemblyProduct("上理畅课助手")]
class Study:Form {
  const string home="http://127.0.0.1:8620/";
  const string run=@"Software\Microsoft\Windows\CurrentVersion\Run";
  const string entry="USSTStudy2";
  readonly WebView2 web = new WebView2();
  readonly NotifyIcon tray=new NotifyIcon();
  readonly TaskCompletionSource<bool> ready=new TaskCompletionSource<bool>();
  readonly string root=AppDomain.CurrentDomain.BaseDirectory;
  readonly bool silent,smoke;
  bool exiting,loaded;
  string last="home";
  Process node;
  public class Notice {public string title {get;set;} public string body {get;set;} public string kind {get;set;}}
  [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
  [STAThread] static void Main(string[] args){
    try{SetProcessDpiAwarenessContext(new IntPtr(-4));}catch{}
    bool test=Array.IndexOf(args,"--smoke")>=0;
    bool own;
    string id="Local\\USSTStudy2"+(test?"Smoke":"");
    using(var mutex=new Mutex(true,id,out own))
    using(var show=new EventWaitHandle(false,EventResetMode.AutoReset,id+"Show")){
      if(!own){show.Set();return;}
      Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
      var window=new Study(test||Array.IndexOf(args,"--tray")>=0,test);
      var handle=window.Handle;
      var reg=ThreadPool.RegisterWaitForSingleObject(show,delegate{if(!window.IsDisposed)window.BeginInvoke(new Action(()=>window.OpenTab("")));},null,-1,false);
      Application.Run(window);
      reg.Unregister(null);
    }
  }
  public Study(bool quiet,bool test){
    silent=quiet;smoke=test;Text="上理畅课助手  ·  正在启动";StartPosition=FormStartPosition.CenterScreen;
    MinimumSize=new Size(860,600);Size=new Size(1280,850);
    Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
    BackColor=Color.FromArgb(243,246,251);
    if(silent){Opacity=0;ShowInTaskbar=false;}
    var menu=new ContextMenuStrip();
    menu.Items.Add("今日总览",null,(s,e)=>OpenTab("home"));
    menu.Items.Add("课堂签到",null,(s,e)=>OpenTab("active"));
    menu.Items.Add("查看课表",null,(s,e)=>OpenTab("timetable"));
    menu.Items.Add("作业待办",null,(s,e)=>OpenTab("homework"));
    menu.Items.Add("课程资料",null,(s,e)=>OpenTab("library"));
    menu.Items.Add(new ToolStripSeparator());
    menu.Items.Add("退出助手",null,(s,e)=>Quit());
    tray.Icon=Icon;tray.Text="上理畅课助手 2.0";tray.ContextMenuStrip=menu;tray.Visible=!smoke;
    tray.DoubleClick+=(s,e)=>OpenTab("");
    tray.BalloonTipClicked+=(s,e)=>OpenTab(last);
    web.Dock=DockStyle.Fill;Controls.Add(web);
    Shown+=async(s,e)=>{if(silent)Hide();await Start();};
    FormClosing+=(s,e)=>{if(!exiting&&e.CloseReason==CloseReason.UserClosing){e.Cancel=true;Hide();}else exiting=true;};
    FormClosed+=(s,e)=>{tray.Visible=false;tray.Dispose();web.Dispose();StopNode();};
  }
  void StopNode(){
    try{if(node!=null&&!node.HasExited){node.StandardInput.WriteLine("exit");if(!node.WaitForExit(2300))node.Kill();}}catch{try{node.Kill();}catch{}}
  }
  void Quit(){exiting=true;Close();}
  string Url {get{return smoke?"http://127.0.0.1:18628/":home;}}
  void OpenTab(string tab){
    Opacity=1;ShowInTaskbar=true;Show();WindowState=FormWindowState.Normal;Activate();
    if(loaded&&tab!="")web.CoreWebView2.PostWebMessageAsString("go:"+tab);
  }
  void Output(object sender,DataReceivedEventArgs e){
    if(e.Data=="USST_READY")ready.TrySetResult(true);
    if(e.Data==null||!e.Data.StartsWith("USST_EVENT ")||exiting)return;
    try{
      var n=new JavaScriptSerializer().Deserialize<Notice>(e.Data.Substring(11));
      BeginInvoke(new Action(()=>{last=n.kind=="class"?"timetable":n.kind;tray.ShowBalloonTip(7000,n.title,n.body,ToolTipIcon.Info);}));
    }catch{}
  }
  void ControlsMessage(object sender,CoreWebView2WebMessageReceivedEventArgs e){
    if(!e.Source.StartsWith(Url,StringComparison.Ordinal))return;
    try{
      string code=e.TryGetWebMessageAsString();
      if(code=="folder"){
        using(var dlg=new FolderBrowserDialog()){
          dlg.Description="选择资料归档位置";
          if(dlg.ShowDialog(this)==DialogResult.OK)web.CoreWebView2.PostWebMessageAsString("folder:"+dlg.SelectedPath);
        }
      }else if(code=="test"){
        tray.ShowBalloonTip(4000,"上理畅课助手","桌面通知测试成功",ToolTipIcon.Info);
      }else if(code=="ready"||code=="enable"||code=="disable"){
        using(var key=Registry.CurrentUser.OpenSubKey(run,code!="ready")){
          if(code=="enable")key.SetValue(entry,"\""+Application.ExecutablePath+"\" --tray");
          if(code=="disable")key.DeleteValue(entry,false);
          web.CoreWebView2.PostWebMessageAsString("startup:"+(key!=null&&key.GetValue(entry)!=null?"1":"0"));
        }
      }
    }catch(Exception ex){if(!smoke)MessageBox.Show(ex.Message);}
  }
  async Task Start(){
    try{
      string data=smoke?Environment.GetEnvironmentVariable("USST_DATA_DIR"):Path.Combine(root,".data");
      if(smoke&&String.IsNullOrWhiteSpace(data))throw new Exception("Smoke data missing");
      var pi=new ProcessStartInfo(Path.Combine(root,"runtime","node.exe"),"server/index.mjs"){
        UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=root,RedirectStandardOutput=true,RedirectStandardInput=true,StandardOutputEncoding=Encoding.UTF8
      };
      pi.EnvironmentVariables["USST_DATA_DIR"]=data;pi.EnvironmentVariables["USST_DESKTOP"]="1";
      pi.EnvironmentVariables["HOST"]="127.0.0.1";pi.EnvironmentVariables["PORT"]=smoke?"18628":"8620";
      node=new Process{StartInfo=pi,EnableRaisingEvents=true};
      node.OutputDataReceived+=Output;
      node.Exited+=(s,e)=>{
        ready.TrySetResult(false);
        if(!exiting&&!IsDisposed)BeginInvoke(new Action(()=>{if(!exiting){if(!smoke)MessageBox.Show("本地服务已退出，请检查端口是否占用，重新打开助手。");Quit();}}));
      };
      node.Start();node.BeginOutputReadLine();
      var env=await CoreWebView2Environment.CreateAsync(null,Path.Combine(data,"WebView2"));
      await web.EnsureCoreWebView2Async(env);
      var core=web.CoreWebView2;
      core.Settings.IsPasswordAutosaveEnabled=false;
      core.Settings.IsGeneralAutofillEnabled=false;
      core.NavigationStarting+=(s,e)=>{if(!e.Uri.StartsWith(Url,StringComparison.Ordinal)&&!e.Uri.StartsWith("blob:"+Url,StringComparison.Ordinal))e.Cancel=true;};
      core.NewWindowRequested+=(s,e)=>{e.Handled=true;Uri link;
        if(Uri.TryCreate(e.Uri,UriKind.Absolute,out link)&&(link.Scheme=="https"||link.Scheme=="http")){
          try{Process.Start(new ProcessStartInfo(link.AbsoluteUri){UseShellExecute=true});}catch{}
        }};
      core.WebMessageReceived+=ControlsMessage;
      core.DownloadStarting+=(s,e)=>{e.Handled=false;};
      core.NavigationCompleted+=async(s,e)=>{
        loaded=e.IsSuccess;Text="上理畅课助手  ·  2.0";
        if(smoke){
          await Task.Delay(950);
          Close();
          await Task.Delay(250);
          bool hidden=!Visible&&!exiting;
          bool connected=await core.ExecuteScriptAsync("document.querySelector('#conn-dot').classList.contains('on')")=="true";
          string report=await core.ExecuteScriptAsync("({title:document.title,bridge:!!window.chrome.webview,form:!!document.querySelector('#login-form'),tab:document.querySelectorAll('.tab').length})");
          File.WriteAllText(Path.Combine(data,"webview.json"),report+" hidden="+hidden+" connected="+connected);Quit();
        }
      };
      if(await Task.WhenAny(ready.Task,Task.Delay(65000))!=ready.Task)throw new Exception("启动超时，请检查网络。");
      if(await ready.Task)core.Navigate(Url);
    }catch(Exception ex){
      if(smoke)File.WriteAllText(Path.Combine(Environment.GetEnvironmentVariable("USST_DATA_DIR")??root,"error.txt"),ex.ToString());
      else if(!exiting)MessageBox.Show("启动失败，请检查 WebView2 和运行文件。\n"+ex.Message);
      Quit();
    }
  }
}
