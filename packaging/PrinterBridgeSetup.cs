using System;
using System.Drawing;
using System.Windows.Forms;
using System.IO;
using System.Reflection;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using Microsoft.Win32;

[assembly: AssemblyTitle("Printer Bridge Setup")]
[assembly: AssemblyDescription("Installation wizard for Printer Bridge Service.")]
[assembly: AssemblyConfiguration("")]
[assembly: AssemblyCompany("LiveRestro POS Systems")]
[assembly: AssemblyProduct("Printer Bridge")]
[assembly: AssemblyCopyright("Copyright © 2026 LiveRestro POS Systems")]
[assembly: AssemblyTrademark("")]
[assembly: AssemblyCulture("")]
[assembly: AssemblyVersion("1.5.0.0")]
[assembly: AssemblyFileVersion("1.5.0.0")]


public class PrinterBridgeSetup : Form
{
    private Panel headerPanel;
    private Label headerTitle;
    private Panel contentPanel;
    private Panel footerPanel;
    
    private Button btnCancel;
    private Button btnBack;
    private Button btnNext; 
    
    // Panels for steps
    private Panel panelWelcome;
    private Panel panelConfig;
    private Panel panelInstall;
    private Panel panelComplete;
    
    private int currentStep = 1;
    
    // Config controls
    private TextBox txtRestaurantId;
    private TextBox txtPrinterToken;
    private Label lblValStatus;
    private Button btnValidate;
    private bool isValidated = false;
    private Panel pnlPrintersList;
    private class PrinterRuleControls
    {
        public CheckBox ChkBill;
        public CheckBox ChkKot;
        public CheckBox ChkTpdKot;
        public ComboBox CmbPaperSize;
        public TextBox TxtPosIds;
    }
    private System.Collections.Generic.Dictionary<string, PrinterRuleControls> printerRuleSelectors = new System.Collections.Generic.Dictionary<string, PrinterRuleControls>();
    private ToolTip printerToolTip = new ToolTip();
    private TextBox txtBillSlogan;
    private TextBox txtLogoPath;
    private Button btnBrowseLogo;
    
    // Install controls
    private TextBox txtProgress;
    private Label lblAction;
    private Button btnBeginInstall;
    private bool isInstalling = false;
    
    // Complete controls
    private Label lblCompleteText;
    private Label lblResIdDetail;
    
    private string validatedRestaurantId = "";
    private string validatedToken = "";

    public PrinterBridgeSetup()
    {
        this.Text = "Printer Bridge Setup";
        this.Size = new Size(600, 525);
        this.FormBorderStyle = FormBorderStyle.FixedDialog;
        this.MaximizeBox = false;
        this.MinimizeBox = false;
        this.StartPosition = FormStartPosition.CenterScreen;
        
        InitializeLayout();
        ShowStep(1);
    }

    private void InitializeLayout()
    {
        // Header Panel
        headerPanel = new Panel();
        headerPanel.Dock = DockStyle.Top;
        headerPanel.Height = 60;
        headerPanel.BackColor = Color.FromArgb(41, 128, 185);
        
        headerTitle = new Label();
        headerTitle.Text = "Printer Bridge Setup";
        headerTitle.Font = new Font("Segoe UI", 16, FontStyle.Bold);
        headerTitle.ForeColor = Color.White;
        headerTitle.Location = new Point(15, 15);
        headerTitle.AutoSize = true;
        headerPanel.Controls.Add(headerTitle);
        
        // Footer Panel
        footerPanel = new Panel();
        footerPanel.Dock = DockStyle.Bottom;
        footerPanel.Height = 50;
        footerPanel.BackColor = Color.FromArgb(240, 240, 240);
        
        btnCancel = new Button();
        btnCancel.Text = "Cancel";
        btnCancel.Location = new Point(500, 12);
        btnCancel.Click += (s, e) => this.Close();
        
        btnNext = new Button();
        btnNext.Text = "Next >";
        btnNext.Location = new Point(415, 12);
        btnNext.Click += btnNext_Click;
        
        btnBack = new Button();
        btnBack.Text = "< Back";
        btnBack.Location = new Point(330, 12);
        btnBack.Click += btnBack_Click;
        
        footerPanel.Controls.Add(btnCancel);
        footerPanel.Controls.Add(btnNext);
        footerPanel.Controls.Add(btnBack);
        
        // Content Panel
        contentPanel = new Panel();
        contentPanel.Dock = DockStyle.Fill;
        contentPanel.Padding = new Padding(15);
        
        this.Controls.Add(contentPanel);
        this.Controls.Add(headerPanel);
        this.Controls.Add(footerPanel);
        
        BuildWelcomePanel();
        BuildConfigPanel();
        BuildInstallPanel();
        BuildCompletePanel();
    }

    private void BuildWelcomePanel()
    {
        panelWelcome = new Panel();
        panelWelcome.Dock = DockStyle.Fill;
        
        Label lblWelcome = new Label();
        lblWelcome.Text = "Welcome to Printer Bridge Setup";
        lblWelcome.Font = new Font("Segoe UI", 14, FontStyle.Bold);
        lblWelcome.Location = new Point(10, 10);
        lblWelcome.AutoSize = true;
        
        Label lblDesc = new Label();
        lblDesc.Text = "This wizard will guide you through the process of installing the Printer Bridge service.\r\n\r\n" +
                       "The Printer Bridge runs as a background Windows Service to automatically poll for print jobs and print receipts.\r\n\r\n" +
                       "Click Next to configure credentials and begin the installation.";
        lblDesc.Font = new Font("Segoe UI", 10);
        lblDesc.Location = new Point(10, 50);
        lblDesc.Size = new Size(450, 180);
        
        panelWelcome.Controls.Add(lblWelcome);
        panelWelcome.Controls.Add(lblDesc);
    }

    private void BuildConfigPanel()
    {
        panelConfig = new Panel();
        panelConfig.Dock = DockStyle.Fill;
        
        Label lblTitle = new Label();
        lblTitle.Text = "Credential Printer Configuration";
        lblTitle.Font = new Font("Segoe UI", 12, FontStyle.Bold);
        lblTitle.Location = new Point(10, 5);
        lblTitle.AutoSize = true;
        
        Label lblRestId = new Label();
        lblRestId.Text = "Restaurant ID:";
        lblRestId.Location = new Point(10, 38);
        lblRestId.AutoSize = true;
        
        txtRestaurantId = new TextBox();
        txtRestaurantId.Text = "";
        txtRestaurantId.Location = new Point(130, 35);
        txtRestaurantId.Size = new Size(320, 22);
        txtRestaurantId.TextChanged += (s, e) => ResetValidation();
        
        Label lblToken = new Label();
        lblToken.Text = "Printer Token:";
        lblToken.Location = new Point(10, 70);
        lblToken.AutoSize = true;
        
        txtPrinterToken = new TextBox();
        txtPrinterToken.Text = "";
        txtPrinterToken.Location = new Point(130, 67);
        txtPrinterToken.Size = new Size(320, 22);
        txtPrinterToken.TextChanged += (s, e) => ResetValidation();
        
        btnValidate = new Button();
        btnValidate.Text = "Validate Credentials";
        btnValidate.Location = new Point(130, 98);
        btnValidate.Size = new Size(150, 25);
        btnValidate.Click += btnValidate_Click;
        
        lblValStatus = new Label();
        lblValStatus.Text = "Status: Credentials Not Checked";
        lblValStatus.ForeColor = Color.OrangeRed;
        lblValStatus.Location = new Point(130, 128);
        lblValStatus.Size = new Size(320, 25);
        lblValStatus.Font = new Font("Segoe UI", 9, FontStyle.Bold);

        Label lblPrintersHeader = new Label();
        lblPrintersHeader.Text = "Detected Windows Printers (Enable Rules Per Printer):";
        lblPrintersHeader.Location = new Point(10, 155);
        lblPrintersHeader.AutoSize = true;
        lblPrintersHeader.Font = new Font("Segoe UI", 9, FontStyle.Bold);

        pnlPrintersList = new Panel();
        pnlPrintersList.Location = new Point(10, 178);
        pnlPrintersList.Size = new Size(558, 98);
        pnlPrintersList.AutoScroll = true;
        pnlPrintersList.BorderStyle = BorderStyle.FixedSingle;
        pnlPrintersList.BackColor = Color.White;

        Label lblTickNote = new Label();
        lblTickNote.Text = "Tick boxes are used only for jobs that do not name a POS printer ID or device name.";
        lblTickNote.Location = new Point(10, 279);
        lblTickNote.Size = new Size(558, 16);
        lblTickNote.Font = new Font("Segoe UI", 7.8f, FontStyle.Italic);
        lblTickNote.ForeColor = Color.DimGray;

        Label lblSlogan = new Label();
        lblSlogan.Text = "Bill Slogan (Opt):";
        lblSlogan.Location = new Point(10, 300);
        lblSlogan.AutoSize = true;

        txtBillSlogan = new TextBox();
        txtBillSlogan.Location = new Point(130, 297);
        txtBillSlogan.Size = new Size(438, 22);

        Label lblLogo = new Label();
        lblLogo.Text = "Bill Logo (Opt):";
        lblLogo.Location = new Point(10, 328);
        lblLogo.AutoSize = true;

        txtLogoPath = new TextBox();
        txtLogoPath.Location = new Point(130, 325);
        txtLogoPath.Size = new Size(358, 22);
        txtLogoPath.ReadOnly = true;

        btnBrowseLogo = new Button();
        btnBrowseLogo.Text = "Browse...";
        btnBrowseLogo.Location = new Point(493, 324);
        btnBrowseLogo.Size = new Size(75, 24);
        btnBrowseLogo.Click += (s, ev) => {
            using (OpenFileDialog ofd = new OpenFileDialog())
            {
                ofd.Filter = "Image Files (*.png;*.jpg;*.jpeg;*.bmp)|*.png;*.jpg;*.jpeg;*.bmp";
                ofd.Title = "Select Restaurant Logo (Optional)";
                if (ofd.ShowDialog() == DialogResult.OK)
                {
                    txtLogoPath.Text = ofd.FileName;
                }
            }
        };

        PopulatePrinters();
        
        panelConfig.Controls.Add(lblTitle);
        panelConfig.Controls.Add(lblRestId);
        panelConfig.Controls.Add(txtRestaurantId);
        panelConfig.Controls.Add(lblToken);
        panelConfig.Controls.Add(txtPrinterToken);
        panelConfig.Controls.Add(btnValidate);
        panelConfig.Controls.Add(lblValStatus);
        panelConfig.Controls.Add(lblPrintersHeader);
        panelConfig.Controls.Add(pnlPrintersList);
        panelConfig.Controls.Add(lblTickNote);
        panelConfig.Controls.Add(lblSlogan);
        panelConfig.Controls.Add(txtBillSlogan);
        panelConfig.Controls.Add(lblLogo);
        panelConfig.Controls.Add(txtLogoPath);
        panelConfig.Controls.Add(btnBrowseLogo);
    }

    private static System.Collections.Generic.HashSet<string> ParseJsonStringArrayField(string json, string fieldName)
    {
        var result = new System.Collections.Generic.HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (string.IsNullOrEmpty(json)) return result;
        var m = System.Text.RegularExpressions.Regex.Match(json, "\"" + System.Text.RegularExpressions.Regex.Escape(fieldName) + "\"\\s*:\\s*\\[(.*?)\\]", System.Text.RegularExpressions.RegexOptions.Singleline);
        if (!m.Success) return result;
        foreach (System.Text.RegularExpressions.Match item in System.Text.RegularExpressions.Regex.Matches(m.Groups[1].Value, "\"((?:\\\\.|[^\"])*)\""))
        {
            string val = item.Groups[1].Value.Replace("\\\"", "\"").Replace("\\\\", "\\").Trim();
            if (!string.IsNullOrEmpty(val)) result.Add(val);
        }
        return result;
    }

    private static System.Collections.Generic.Dictionary<string, string> ParseJsonStringMapField(string json, string fieldName)
    {
        var result = new System.Collections.Generic.Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (string.IsNullOrEmpty(json)) return result;
        var m = System.Text.RegularExpressions.Regex.Match(json, "\"" + System.Text.RegularExpressions.Regex.Escape(fieldName) + "\"\\s*:\\s*\\{(.*?)\\}", System.Text.RegularExpressions.RegexOptions.Singleline);
        if (!m.Success) return result;
        foreach (System.Text.RegularExpressions.Match pair in System.Text.RegularExpressions.Regex.Matches(m.Groups[1].Value, "\"((?:\\\\.|[^\"])*)\"\\s*:\\s*\"((?:\\\\.|[^\"])*)\""))
        {
            string k = pair.Groups[1].Value.Replace("\\\"", "\"").Replace("\\\\", "\\").Trim();
            string v = pair.Groups[2].Value.Replace("\\\"", "\"").Replace("\\\\", "\\").Trim();
            if (!string.IsNullOrEmpty(k)) result[k] = v;
        }
        return result;
    }

    private static string ParseJsonStringField(string json, string fieldName)
    {
        if (string.IsNullOrEmpty(json)) return "";
        var m = System.Text.RegularExpressions.Regex.Match(json, "\"" + System.Text.RegularExpressions.Regex.Escape(fieldName) + "\"\\s*:\\s*\"((?:\\\\.|[^\"])*)\"");
        if (!m.Success) return "";
        return m.Groups[1].Value.Replace("\\\"", "\"").Replace("\\\\", "\\");
    }

    private bool ValidateAndBuildPrinterMap(out System.Collections.Generic.Dictionary<string, string> map, out string errorMsg)
    {
        map = new System.Collections.Generic.Dictionary<string, string>();
        errorMsg = "";
        foreach (var kv in printerRuleSelectors)
        {
            string pName = kv.Key;
            PrinterRuleControls rules = kv.Value;
            string raw = (rules.TxtPosIds != null) ? rules.TxtPosIds.Text : "";
            if (string.IsNullOrWhiteSpace(raw)) continue;

            string[] tokens = raw.Split(new char[] { ',', ';' }, StringSplitOptions.RemoveEmptyEntries);
            foreach (string tok in tokens)
            {
                string trimmed = tok.Trim();
                if (string.IsNullOrEmpty(trimmed)) continue;
                var m = System.Text.RegularExpressions.Regex.Match(trimmed, "^([A-Za-z0-9_]+)");
                if (!m.Success) continue;
                string posId = m.Groups[1].Value.Trim();
                if (map.ContainsKey(posId) && !string.Equals(map[posId], pName, StringComparison.OrdinalIgnoreCase))
                {
                    errorMsg = string.Format("POS printer ID \"{0}\" is linked to both \"{1}\" and \"{2}\".\r\nEach POS printer ID must link to only one Windows printer.", posId, map[posId], pName);
                    return false;
                }
                map[posId] = pName;
            }
        }
        return true;
    }

    private void PopulatePrinters()
    {
        pnlPrintersList.Controls.Clear();
        printerRuleSelectors.Clear();

        // Load existing settings if updating an installed restaurant PC
        string existingJson = "";
        string existingCfgPath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Printer Bridge", "print-worker-config.json");
        if (File.Exists(existingCfgPath))
        {
            try { existingJson = File.ReadAllText(existingCfgPath); } catch { existingJson = ""; }
        }
        var oldBillPrinters = ParseJsonStringArrayField(existingJson, "bill_printers");
        var oldKotPrinters = ParseJsonStringArrayField(existingJson, "kot_printers");
        var oldTpdPrinters = ParseJsonStringArrayField(existingJson, "non_dine_in_kot_printers");
        var oldPaperSizes = ParseJsonStringMapField(existingJson, "printer_paper_sizes");
        var oldPrinterMap = ParseJsonStringMapField(existingJson, "printer_map");
        bool hasOldRoleLists = oldBillPrinters.Count > 0 || oldKotPrinters.Count > 0 || oldTpdPrinters.Count > 0;
        if (txtBillSlogan != null && string.IsNullOrEmpty(txtBillSlogan.Text))
        {
            string oldSlogan = ParseJsonStringField(existingJson, "bill_slogan");
            if (!string.IsNullOrEmpty(oldSlogan)) txtBillSlogan.Text = oldSlogan;
        }
        if (txtLogoPath != null && string.IsNullOrEmpty(txtLogoPath.Text))
        {
            string oldLogo = ParseJsonStringField(existingJson, "logo_path");
            if (!string.IsNullOrEmpty(oldLogo) && File.Exists(oldLogo)) txtLogoPath.Text = oldLogo;
        }

        // Column header strip inside the scrollable panel
        Label hdrPrinter = new Label();
        hdrPrinter.Text = "Printer";
        hdrPrinter.Location = new Point(6, 3);
        hdrPrinter.Size = new Size(134, 16);
        hdrPrinter.Font = new Font("Segoe UI", 7.5f, FontStyle.Bold);
        hdrPrinter.ForeColor = Color.DimGray;
        pnlPrintersList.Controls.Add(hdrPrinter);

        Label hdrBill = new Label();
        hdrBill.Text = "Bill";
        hdrBill.Location = new Point(144, 3);
        hdrBill.Size = new Size(40, 16);
        hdrBill.Font = new Font("Segoe UI", 7.5f, FontStyle.Bold);
        hdrBill.ForeColor = Color.DimGray;
        pnlPrintersList.Controls.Add(hdrBill);

        Label hdrKot = new Label();
        hdrKot.Text = "Dine KOT";
        hdrKot.Location = new Point(186, 3);
        hdrKot.Size = new Size(50, 16);
        hdrKot.Font = new Font("Segoe UI", 7.5f, FontStyle.Bold);
        hdrKot.ForeColor = Color.DimGray;
        pnlPrintersList.Controls.Add(hdrKot);

        Label hdrTpd = new Label();
        hdrTpd.Text = "T/P/D KOT";
        hdrTpd.Location = new Point(239, 3);
        hdrTpd.Size = new Size(72, 16);
        hdrTpd.Font = new Font("Segoe UI", 7.5f, FontStyle.Bold);
        hdrTpd.ForeColor = Color.DimGray;
        pnlPrintersList.Controls.Add(hdrTpd);

        Label hdrPaper = new Label();
        hdrPaper.Text = "Paper";
        hdrPaper.Location = new Point(314, 3);
        hdrPaper.Size = new Size(60, 16);
        hdrPaper.Font = new Font("Segoe UI", 7.5f, FontStyle.Bold);
        hdrPaper.ForeColor = Color.DimGray;
        pnlPrintersList.Controls.Add(hdrPaper);

        Label hdrPosIds = new Label();
        hdrPosIds.Text = "POS IDs (e.g. 91 - Chinese)";
        hdrPosIds.Location = new Point(380, 3);
        hdrPosIds.Size = new Size(155, 16);
        hdrPosIds.Font = new Font("Segoe UI", 7.5f, FontStyle.Bold);
        hdrPosIds.ForeColor = Color.DimGray;
        pnlPrintersList.Controls.Add(hdrPosIds);

        int yPos = 22;
        try
        {
            foreach (string p in System.Drawing.Printing.PrinterSettings.InstalledPrinters)
            {
                bool isVirtual = p.IndexOf("OneNote", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                 p.IndexOf("PDF", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                 p.IndexOf("XPS", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                 p.IndexOf("Fax", StringComparison.OrdinalIgnoreCase) >= 0;

                Label lblName = new Label();
                lblName.Text = p;
                lblName.Location = new Point(6, yPos + 3);
                lblName.Size = new Size(134, 20);
                lblName.Font = new Font("Segoe UI", 8.2f, FontStyle.Regular);
                lblName.AutoEllipsis = true;
                printerToolTip.SetToolTip(lblName, p);

                CheckBox chkBill = new CheckBox();
                chkBill.Text = "Bill";
                chkBill.Location = new Point(144, yPos);
                chkBill.Size = new Size(42, 22);
                chkBill.Font = new Font("Segoe UI", 7.8f, FontStyle.Regular);
                chkBill.Checked = hasOldRoleLists ? oldBillPrinters.Contains(p) : !isVirtual;
                printerToolTip.SetToolTip(chkBill, "Used only when job has no POS printer ID or device name");

                CheckBox chkKot = new CheckBox();
                chkKot.Text = "KOT";
                chkKot.Location = new Point(186, yPos);
                chkKot.Size = new Size(49, 22);
                chkKot.Font = new Font("Segoe UI", 7.8f, FontStyle.Regular);
                chkKot.Checked = hasOldRoleLists ? oldKotPrinters.Contains(p) : !isVirtual;
                printerToolTip.SetToolTip(chkKot, "Used only when job has no POS printer ID or device name");

                CheckBox chkTpd = new CheckBox();
                chkTpd.Text = "KOT Only";
                chkTpd.Location = new Point(239, yPos);
                chkTpd.Size = new Size(72, 22);
                chkTpd.Font = new Font("Segoe UI", 7.8f, FontStyle.Regular);
                chkTpd.Checked = hasOldRoleLists ? oldTpdPrinters.Contains(p) : !isVirtual;
                printerToolTip.SetToolTip(chkTpd, "Used only when job has no POS printer ID or device name");

                ComboBox cmbPaper = new ComboBox();
                cmbPaper.DropDownStyle = ComboBoxStyle.DropDownList;
                cmbPaper.Items.AddRange(new object[] { "80mm", "58mm" });
                string oldSize;
                cmbPaper.SelectedIndex = (oldPaperSizes.TryGetValue(p, out oldSize) && oldSize.StartsWith("58", StringComparison.OrdinalIgnoreCase)) ? 1 : 0;
                cmbPaper.Location = new Point(314, yPos + 1);
                cmbPaper.Size = new Size(60, 22);
                cmbPaper.Font = new Font("Segoe UI", 7.8f, FontStyle.Regular);
                printerToolTip.SetToolTip(cmbPaper, "Paper size for bill formatting (58mm = 2-inch, 80mm = 3-inch)");

                var existingIdsForPrinter = new System.Collections.Generic.List<string>();
                foreach (var mkv in oldPrinterMap)
                {
                    if (string.Equals(mkv.Value, p, StringComparison.OrdinalIgnoreCase))
                    {
                        existingIdsForPrinter.Add(mkv.Key);
                    }
                }
                TextBox txtPosIds = new TextBox();
                txtPosIds.Location = new Point(380, yPos + 1);
                txtPosIds.Size = new Size(150, 22);
                txtPosIds.Font = new Font("Segoe UI", 8.0f, FontStyle.Regular);
                txtPosIds.Text = string.Join(", ", existingIdsForPrinter.ToArray());
                printerToolTip.SetToolTip(txtPosIds, "Comma-separated POS printer IDs, optional label allowed (e.g. 91 - Chinese, 95)");

                PrinterRuleControls rules = new PrinterRuleControls();
                rules.ChkBill = chkBill;
                rules.ChkKot = chkKot;
                rules.ChkTpdKot = chkTpd;
                rules.CmbPaperSize = cmbPaper;
                rules.TxtPosIds = txtPosIds;

                pnlPrintersList.Controls.Add(lblName);
                pnlPrintersList.Controls.Add(chkBill);
                pnlPrintersList.Controls.Add(chkKot);
                pnlPrintersList.Controls.Add(chkTpd);
                pnlPrintersList.Controls.Add(cmbPaper);
                pnlPrintersList.Controls.Add(txtPosIds);
                printerRuleSelectors[p] = rules;

                yPos += 25;
            }
        }
        catch { }

        if (printerRuleSelectors.Count == 0)
        {
            Label lblNone = new Label();
            lblNone.Text = "No Windows printers detected.";
            lblNone.Location = new Point(8, 26);
            lblNone.AutoSize = true;
            pnlPrintersList.Controls.Add(lblNone);
        }
    }

    private static string EscapeJson(string s)
    {
        if (string.IsNullOrEmpty(s)) return "";
        return s.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", "").Replace("\n", " ");
    }

    private static string ToJsonStringArray(System.Collections.Generic.List<string> items)
    {
        System.Collections.Generic.List<string> escaped = new System.Collections.Generic.List<string>();
        foreach (string item in items)
        {
            if (!string.IsNullOrEmpty(item))
            {
                escaped.Add("\"" + EscapeJson(item) + "\"");
            }
        }
        return "[" + string.Join(", ", escaped.ToArray()) + "]";
    }

    private static string ToJsonStringMap(System.Collections.Generic.Dictionary<string, string> map)
    {
        System.Collections.Generic.List<string> pairs = new System.Collections.Generic.List<string>();
        foreach (var kv in map)
        {
            if (!string.IsNullOrEmpty(kv.Key) && !string.IsNullOrEmpty(kv.Value))
            {
                pairs.Add("\"" + EscapeJson(kv.Key) + "\": \"" + EscapeJson(kv.Value) + "\"");
            }
        }
        return "{" + string.Join(", ", pairs.ToArray()) + "}";
    }

    private void BuildInstallPanel()
    {
        panelInstall = new Panel();
        panelInstall.Dock = DockStyle.Fill;
        
        lblAction = new Label();
        lblAction.Text = "Click 'Install' to start installing components.";
        lblAction.Font = new Font("Segoe UI", 10, FontStyle.Bold);
        lblAction.Location = new Point(10, 5);
        lblAction.AutoSize = true;
        
        btnBeginInstall = new Button();
        btnBeginInstall.Text = "Install Printer Bridge";
        btnBeginInstall.Location = new Point(10, 30);
        btnBeginInstall.Size = new Size(180, 30);
        btnBeginInstall.Font = new Font("Segoe UI", 9, FontStyle.Bold);
        btnBeginInstall.Click += btnBeginInstall_Click;
        
        txtProgress = new TextBox();
        txtProgress.Multiline = true;
        txtProgress.ReadOnly = true;
        txtProgress.ScrollBars = ScrollBars.Vertical;
        txtProgress.Location = new Point(10, 75);
        txtProgress.Size = new Size(450, 160);
        txtProgress.BackColor = Color.Black;
        txtProgress.ForeColor = Color.LightGreen;
        txtProgress.Font = new Font("Consolas", 9);
        
        panelInstall.Controls.Add(lblAction);
        panelInstall.Controls.Add(btnBeginInstall);
        panelInstall.Controls.Add(txtProgress);
    }

    private void BuildCompletePanel()
    {
        panelComplete = new Panel();
        panelComplete.Dock = DockStyle.Fill;
        
        lblCompleteText = new Label();
        lblCompleteText.Text = "Printer Bridge installed successfully.";
        lblCompleteText.Font = new Font("Segoe UI", 14, FontStyle.Bold);
        lblCompleteText.ForeColor = Color.FromArgb(39, 174, 96);
        lblCompleteText.Location = new Point(10, 10);
        lblCompleteText.AutoSize = true;
        
        lblResIdDetail = new Label();
        lblResIdDetail.Text = "Restaurant ID: ";
        lblResIdDetail.Font = new Font("Segoe UI", 10, FontStyle.Bold);
        lblResIdDetail.Location = new Point(10, 45);
        lblResIdDetail.Size = new Size(450, 70);
        
        Label lblBackground = new Label();
        lblBackground.Text = "Printer Bridge is running in the background\r\nand will automatically start with Windows.";
        lblBackground.Font = new Font("Segoe UI", 10);
        lblBackground.Location = new Point(10, 125);
        lblBackground.Size = new Size(450, 50);
        
        panelComplete.Controls.Add(lblCompleteText);
        panelComplete.Controls.Add(lblResIdDetail);
        panelComplete.Controls.Add(lblBackground);
    }

    private void ShowStep(int step)
    {
        contentPanel.Controls.Clear();
        currentStep = step;
        
        if (step == 1)
        {
            contentPanel.Controls.Add(panelWelcome);
            btnBack.Enabled = false;
            btnNext.Enabled = true;
            btnNext.Text = "Next >";
            btnCancel.Enabled = true;
        }
        else if (step == 2)
        {
            contentPanel.Controls.Add(panelConfig);
            btnBack.Enabled = true;
            btnNext.Enabled = isValidated;
            btnNext.Text = "Next >";
            btnCancel.Enabled = true;
        }
        else if (step == 3)
        {
            contentPanel.Controls.Add(panelInstall);
            btnBack.Enabled = !isInstalling;
            btnNext.Enabled = false;
            btnNext.Text = "Next >";
            btnCancel.Enabled = !isInstalling;
        }
        else if (step == 4)
        {
            contentPanel.Controls.Add(panelComplete);
            btnBack.Visible = false;
            btnNext.Enabled = true;
            btnNext.Text = "Finish";
            btnCancel.Visible = false;
        }
    }

    private void btnNext_Click(object sender, EventArgs e)
    {
        if (currentStep == 2)
        {
            System.Collections.Generic.Dictionary<string, string> checkMap;
            string mapError;
            if (!ValidateAndBuildPrinterMap(out checkMap, out mapError))
            {
                MessageBox.Show(mapError, "Duplicate POS Printer ID", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
        }
        if (currentStep < 3)
        {
            ShowStep(currentStep + 1);
        }
        else if (currentStep == 4)
        {
            this.Close();
        }
    }

    private void btnBack_Click(object sender, EventArgs e)
    {
        if (currentStep > 1)
        {
            ShowStep(currentStep - 1);
        }
    }

    private void ResetValidation()
    {
        isValidated = false;
        btnNext.Enabled = false;
        lblValStatus.Text = "Status: Credentials Changed. Validate again.";
        lblValStatus.ForeColor = Color.OrangeRed;
    }

    private void btnValidate_Click(object sender, EventArgs e)
    {
        btnValidate.Enabled = false;
        lblValStatus.Text = "Validating, please wait...";
        lblValStatus.ForeColor = Color.DarkBlue;
        string restIdInput = txtRestaurantId.Text;
        string tokenInput = txtPrinterToken.Text;

        System.Threading.ThreadPool.QueueUserWorkItem(_ => {
            string errorMsg;
            bool valid = ValidateCredentials(restIdInput, tokenInput, out errorMsg);
            try
            {
                this.Invoke((MethodInvoker)delegate {
                    if (valid)
                    {
                        isValidated = true;
                        validatedRestaurantId = restIdInput.Trim();
                        validatedToken = tokenInput.Trim();
                        lblValStatus.Text = string.IsNullOrEmpty(errorMsg) ? "✓ Credentials Valid" : "✓ " + errorMsg;
                        lblValStatus.ForeColor = string.IsNullOrEmpty(errorMsg) ? Color.Green : Color.DarkOrange;
                        btnNext.Enabled = true;
                    }
                    else
                    {
                        isValidated = false;
                        lblValStatus.Text = "❌ Validation Failed:\r\n" + errorMsg;
                        lblValStatus.ForeColor = Color.Red;
                        btnNext.Enabled = false;
                    }
                    btnValidate.Enabled = true;
                });
            }
            catch { }
        });
    }

    private bool ValidateCredentials(string restaurantId, string token, out string errorMsg)
    {
        errorMsg = "";
        if (string.IsNullOrEmpty(restaurantId))
        {
            errorMsg = "Restaurant ID cannot be empty.";
            return false;
        }
        if (string.IsNullOrEmpty(token))
        {
            errorMsg = "Printer Token cannot be empty.";
            return false;
        }

        int idVal;
        if (!int.TryParse(restaurantId.Trim(), out idVal))
        {
            errorMsg = "Restaurant ID must be a numeric value.";
            return false;
        }

        // Validate Token format (64-character hex)
        string cleanedToken = token.Trim();
        if (cleanedToken.Length != 64)
        {
            errorMsg = "Printer Token must be exactly 64 characters long.";
            return false;
        }

        foreach (char c in cleanedToken)
        {
            if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')))
            {
                errorMsg = "Printer Token must be a valid hexadecimal key (0-9, a-f).";
                return false;
            }
        }

        try
        {
            System.Net.ServicePointManager.SecurityProtocol = (System.Net.SecurityProtocolType)3072 | System.Net.SecurityProtocolType.Tls;
            string url = string.Format("https://pos.liverestro.com/api/v1/print-queue/{0}/pending", idVal);
            var request = (System.Net.HttpWebRequest)System.Net.WebRequest.Create(url);
            request.Method = "GET";
            request.Proxy = null;
            request.Headers.Add("Authorization", "Bearer " + token.Trim());
            request.Headers.Add("X-Printer-Token", token.Trim());
            request.Timeout = 20000;
            
            using (var response = (System.Net.HttpWebResponse)request.GetResponse())
            {
                if (response.StatusCode == System.Net.HttpStatusCode.OK)
                {
                    return true;
                }
                else
                {
                    errorMsg = "Invalid response from server. Status code: " + response.StatusCode;
                    return false;
                }
            }
        }
        catch (System.Net.WebException ex)
        {
            if (ex.Response != null)
            {
                var resp = (System.Net.HttpWebResponse)ex.Response;
                int code = (int)resp.StatusCode;
                if (resp.StatusCode == System.Net.HttpStatusCode.Unauthorized || resp.StatusCode == System.Net.HttpStatusCode.Forbidden)
                {
                    errorMsg = "Invalid credentials (HTTP " + code + ").";
                    return false;
                }
                errorMsg = "HTTP " + code + " " + resp.StatusDescription;
                return false;
            }
            errorMsg = "Offline/Timeout (Format Valid - Proceeding)";
            return true;
        }
        catch (Exception)
        {
            errorMsg = "Offline/Timeout (Format Valid - Proceeding)";
            return true;
        }
    }

    private void LogProgress(string msg)
    {
        txtProgress.AppendText(msg + "\r\n");
        this.Update();
    }

    private void btnBeginInstall_Click(object sender, EventArgs e)
    {
        isInstalling = true;
        btnBeginInstall.Enabled = false;
        btnBack.Enabled = false;
        btnCancel.Enabled = false;
        
        Thread installThread = new Thread(DoInstallation);
        installThread.Start();
    }

    private void DoInstallation()
    {
        try
        {
            string appDir = @"C:\Program Files\Printer Bridge";
            
            // Stop service and any lingering worker/service processes to release all file locks cleanly
            try
            {
                ProcessStartInfo psiStop = new ProcessStartInfo("net", "stop PrinterBridge");
                psiStop.CreateNoWindow = true;
                psiStop.UseShellExecute = false;
                Process p = Process.Start(psiStop);
                if (p != null) p.WaitForExit(5000);
            }
            catch {}

            try
            {
                foreach (var procName in new[] { "PrinterBridgeService", "node" })
                {
                    foreach (var proc in Process.GetProcessesByName(procName))
                    {
                        try
                        {
                            if (procName == "PrinterBridgeService" ||
                                (proc.MainModule != null && proc.MainModule.FileName != null &&
                                 proc.MainModule.FileName.StartsWith(appDir, StringComparison.OrdinalIgnoreCase)))
                            {
                                ProcessStartInfo tkPsi = new ProcessStartInfo("taskkill.exe", "/F /T /PID " + proc.Id);
                                tkPsi.CreateNoWindow = true;
                                tkPsi.UseShellExecute = false;
                                tkPsi.WindowStyle = ProcessWindowStyle.Hidden;
                                using (Process tk = Process.Start(tkPsi))
                                {
                                    if (tk != null) tk.WaitForExit(4000);
                                }
                                try { if (!proc.HasExited) proc.Kill(); } catch {}
                                try { proc.WaitForExit(2000); } catch {}
                            }
                        }
                        catch {}
                    }
                }
            }
            catch {}

            // Kill any orphaned raw-print.ps1 -Daemon processes left behind from prior crashes/kills
            try
            {
                string psKillCmd = "Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*raw-print.ps1*' -and $_.CommandLine -like '*-Daemon*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
                ProcessStartInfo kpPsi = new ProcessStartInfo("powershell.exe", "-NoProfile -NonInteractive -WindowStyle Hidden -Command \"" + psKillCmd + "\"");
                kpPsi.CreateNoWindow = true;
                kpPsi.UseShellExecute = false;
                kpPsi.WindowStyle = ProcessWindowStyle.Hidden;
                using (Process kp = Process.Start(kpPsi))
                {
                    if (kp != null) kp.WaitForExit(5000);
                }
            }
            catch {}

            // Clean stale lock files from BOTH Temp and ProgramData\PrinterBridge so PID reuse never blocks startup
            try
            {
                foreach (string lockDir in new[] { Path.GetTempPath(), Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "PrinterBridge") })
                {
                    if (Directory.Exists(lockDir))
                    {
                        foreach (string lf in Directory.GetFiles(lockDir, "print-worker-*.lock"))
                        {
                            try { File.Delete(lf); } catch {}
                        }
                    }
                }
            }
            catch {}

            if (!Directory.Exists(appDir)) Directory.CreateDirectory(appDir);
            
            // Create logs directory first to allow logging
            string logsDir = Path.Combine(appDir, "logs");
            try { if (!Directory.Exists(logsDir)) Directory.CreateDirectory(logsDir); } catch {}
            
            LogProgress("Installing Printer Bridge...");
            WriteToLog(logsDir, "INFO", "Installation Started");
            WriteToLog(logsDir, "INFO", "Credential Validation Successful");

            // Extract node.exe and other files
            LogProgress("Extracting application components...");
            ExtractResource("node.exe", Path.Combine(appDir, "node.exe"));
            ExtractResource("print-worker-restaurant.js", Path.Combine(appDir, "print-worker-restaurant.js"));
            ExtractResource("raw-print.ps1", Path.Combine(appDir, "raw-print.ps1"));
            ExtractResource("PrinterBridgeService.exe", Path.Combine(appDir, "PrinterBridgeService.exe"));
            ExtractResource("Uninstall.exe", Path.Combine(appDir, "Uninstall.exe"));
            
            string zipPath = Path.Combine(appDir, "node_modules.zip");
            ExtractResource("node_modules.zip", zipPath);

            LogProgress("Installing required dependencies...");
            string nmDir = Path.Combine(appDir, "node_modules");
            if (!Directory.Exists(nmDir)) Directory.CreateDirectory(nmDir);
            
            try
            {
                using (var archive = System.IO.Compression.ZipFile.OpenRead(zipPath))
                {
                    bool hasRootFolder = false;
                    foreach (var entry in archive.Entries)
                    {
                        if (entry.FullName.StartsWith("node_modules/", StringComparison.OrdinalIgnoreCase) ||
                            entry.FullName.StartsWith("node_modules\\", StringComparison.OrdinalIgnoreCase))
                        {
                            hasRootFolder = true;
                            break;
                        }
                    }
                    if (hasRootFolder)
                    {
                        System.IO.Compression.ZipFile.ExtractToDirectory(zipPath, appDir);
                    }
                    else
                    {
                        System.IO.Compression.ZipFile.ExtractToDirectory(zipPath, nmDir);
                    }
                }
            }
            catch
            {
                try { System.IO.Compression.ZipFile.ExtractToDirectory(zipPath, nmDir); } catch {}
            }
            
            // Clean up zip
            try { File.Delete(zipPath); } catch {}

            LogProgress("Saving configuration...");
            int restId = 1;
            int.TryParse(validatedRestaurantId, out restId);
            
            System.Collections.Generic.List<string> billPrinters = new System.Collections.Generic.List<string>();
            System.Collections.Generic.List<string> kotPrinters = new System.Collections.Generic.List<string>();
            System.Collections.Generic.List<string> tpdKotPrinters = new System.Collections.Generic.List<string>();
            System.Collections.Generic.Dictionary<string, string> printerPaperSizes = new System.Collections.Generic.Dictionary<string, string>();
            System.Collections.Generic.Dictionary<string, string> printerMap = new System.Collections.Generic.Dictionary<string, string>();
            string mapErr = "";
            string selectedBill = "";
            string selectedKot = "";
            bool kotPrintToBoth = false;
            string billSlogan = "";
            string sourceLogoPath = "";
            int totalDetectedPrinters = 0;
            this.Invoke((MethodInvoker)delegate {
                if (txtBillSlogan != null) billSlogan = txtBillSlogan.Text.Trim();
                if (txtLogoPath != null) sourceLogoPath = txtLogoPath.Text.Trim();
                totalDetectedPrinters = printerRuleSelectors.Count;
                ValidateAndBuildPrinterMap(out printerMap, out mapErr);
                foreach (var kv in printerRuleSelectors)
                {
                    string pName = kv.Key;
                    PrinterRuleControls rules = kv.Value;
                    bool doBill = rules.ChkBill != null && rules.ChkBill.Checked;
                    bool doKot = rules.ChkKot != null && rules.ChkKot.Checked;
                    bool doTpdKot = rules.ChkTpdKot != null && rules.ChkTpdKot.Checked;
                    string paperSize = (rules.CmbPaperSize != null && rules.CmbPaperSize.SelectedItem != null)
                        ? rules.CmbPaperSize.SelectedItem.ToString()
                        : "80mm";

                    printerPaperSizes[pName] = paperSize;
                    if (doBill) billPrinters.Add(pName);
                    if (doKot) kotPrinters.Add(pName);
                    if (doTpdKot) tpdKotPrinters.Add(pName);
                    if (doBill && (doKot || doTpdKot)) kotPrintToBoth = true;
                }
            });

            if (billPrinters.Count > 0) selectedBill = billPrinters[0];
            if (kotPrinters.Count > 0) selectedKot = kotPrinters[0];
            else if (tpdKotPrinters.Count > 0) selectedKot = tpdKotPrinters[0];

            if (totalDetectedPrinters == 0)
            {
                selectedBill = "TP 3260";
                selectedKot = "TP 3260";
                billPrinters.Add(selectedBill);
                kotPrinters.Add(selectedKot);
                tpdKotPrinters.Add(selectedKot);
                kotPrintToBoth = true;
            }
            string defaultPrinterName = !string.IsNullOrEmpty(selectedBill) ? selectedBill : selectedKot;

            string existingRestName = "";
            string existingInsta = "";
            string existingBar = "";
            string existingDelivery = "";
            bool existingDisableRawCut = false;
            string cfgFile = Path.Combine(appDir, "print-worker-config.json");
            if (File.Exists(cfgFile))
            {
                try
                {
                    string oldJson = File.ReadAllText(cfgFile);
                    existingRestName = ParseJsonStringField(oldJson, "restaurant_name");
                    existingInsta = ParseJsonStringField(oldJson, "instagram_handle");
                    existingBar = ParseJsonStringField(oldJson, "bar_printer_name");
                    existingDelivery = ParseJsonStringField(oldJson, "delivery_printer_name");
                    if (System.Text.RegularExpressions.Regex.IsMatch(oldJson, "\"disable_raw_cut\"\\s*:\\s*true"))
                    {
                        existingDisableRawCut = true;
                    }
                    // Preserve any saved printer_paper_sizes / printer_map entries for printers not currently attached
                    var oldPaperSizesSaved = ParseJsonStringMapField(oldJson, "printer_paper_sizes");
                    foreach (var kv in oldPaperSizesSaved)
                    {
                        if (!printerPaperSizes.ContainsKey(kv.Key)) printerPaperSizes[kv.Key] = kv.Value;
                    }
                    var oldMapSaved = ParseJsonStringMapField(oldJson, "printer_map");
                    foreach (var kv in oldMapSaved)
                    {
                        if (!printerMap.ContainsKey(kv.Key) && !printerRuleSelectors.ContainsKey(kv.Value))
                        {
                            printerMap[kv.Key] = kv.Value;
                        }
                    }
                }
                catch {}
            }

            string savedLogoPath = "";
            if (!string.IsNullOrEmpty(sourceLogoPath) && File.Exists(sourceLogoPath))
            {
                try
                {
                    string ext = Path.GetExtension(sourceLogoPath);
                    savedLogoPath = Path.Combine(appDir, "logo" + ext);
                    if (!string.Equals(Path.GetFullPath(sourceLogoPath), Path.GetFullPath(savedLogoPath), StringComparison.OrdinalIgnoreCase))
                    {
                        File.Copy(sourceLogoPath, savedLogoPath, true);
                    }
                }
                catch { savedLogoPath = ""; }
            }

            string disableRawCutLine = existingDisableRawCut ? "  \"disable_raw_cut\": true,\r\n" : "";
            string configJson = string.Format(
                "{{\r\n  \"api_url\": \"https://pos.liverestro.com/api/v1\",\r\n  \"printer_token\": \"{0}\",\r\n  \"restaurant_id\": {1},\r\n  \"restaurant_name\": \"{2}\",\r\n  \"instagram_handle\": \"{3}\",\r\n  \"bill_slogan\": \"{10}\",\r\n  \"logo_path\": \"{11}\",\r\n  \"printer_name\": \"{4}\",\r\n  \"bill_printer_name\": \"{5}\",\r\n  \"kot_printer_name\": \"{6}\",\r\n  \"kot_print_to_both\": {9},\r\n  \"bill_printers\": {12},\r\n  \"kot_printers\": {13},\r\n  \"non_dine_in_kot_printers\": {14},\r\n  \"printer_paper_sizes\": {15},\r\n  \"printer_map\": {16},\r\n{17}  \"bar_printer_name\": \"{7}\",\r\n  \"delivery_printer_name\": \"{8}\",\r\n  \"default_table\": \"Table-1\",\r\n  \"printers\": {{\r\n    \"_80Series2\": \"{5}\",\r\n    \"80Series\": \"{5}\",\r\n    \"Default Bill Printer\": \"{5}\",\r\n    \"Bill Printer\": \"{5}\",\r\n    \"Billing Printer\": \"{5}\",\r\n    \"Counter Printer\": \"{5}\",\r\n    \"Kitchen Printer\": \"{6}\",\r\n    \"KOT Printer\": \"{6}\",\r\n    \"Kitchen\": \"{6}\",\r\n    \"KOT\": \"{6}\"\r\n  }},\r\n  \"polling_interval\": 300\r\n}}",
                EscapeJson(validatedToken),
                restId,
                EscapeJson(existingRestName),
                EscapeJson(existingInsta),
                EscapeJson(defaultPrinterName),
                EscapeJson(selectedBill),
                EscapeJson(selectedKot),
                EscapeJson(existingBar),
                EscapeJson(existingDelivery),
                kotPrintToBoth ? "true" : "false",
                EscapeJson(billSlogan),
                EscapeJson(savedLogoPath),
                ToJsonStringArray(billPrinters),
                ToJsonStringArray(kotPrinters),
                ToJsonStringArray(tpdKotPrinters),
                ToJsonStringMap(printerPaperSizes),
                ToJsonStringMap(printerMap),
                disableRawCutLine
            );
            
            File.WriteAllText(Path.Combine(appDir, "print-worker-config.json"), configJson);
            WriteToLog(logsDir, "INFO", "Configuration Saved");

            LogProgress("Installing Windows Service...");
            string binPath = Path.Combine(appDir, "PrinterBridgeService.exe");
            bool installed = NativeServiceInstaller.InstallAndStartService("PrinterBridge", "Printer Bridge Service", binPath);
            if (!installed)
            {
                WriteToLog(logsDir, "ERROR", "Failed to install Windows Service via Service Control Manager.");
                throw new Exception("Failed to install Printer Bridge Windows Service.");
            }
            WriteToLog(logsDir, "INFO", "Service Installed and Started");

            LogProgress("Registering uninstallation keys...");
            RegisterUninstallKey(appDir);

            LogProgress("Creating Start Menu shortcuts...");
            try
            {
                string commonPrograms = Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms);
                string startMenuDir = Path.Combine(commonPrograms, "Printer Bridge");
                if (!Directory.Exists(startMenuDir))
                {
                    Directory.CreateDirectory(startMenuDir);
                }

                string uninstallLnk = Path.Combine(startMenuDir, "Uninstall Printer Bridge.lnk");
                string targetExe = Path.Combine(appDir, "Uninstall.exe");
                
                Type shellType = Type.GetTypeFromCLSID(new Guid("72C24DD5-D70A-438B-8A42-98424B88AFB8"));
                if (shellType != null)
                {
                    dynamic shell = Activator.CreateInstance(shellType);
                    dynamic shortcut = shell.CreateShortcut(uninstallLnk);
                    shortcut.TargetPath = targetExe;
                    shortcut.Description = "Uninstall Printer Bridge";
                    shortcut.WorkingDirectory = appDir;
                    shortcut.Save();
                }
            }
            catch (Exception ex)
            {
                WriteToLog(logsDir, "WARNING", "Failed to create Start Menu shortcuts: " + ex.Message);
            }

            LogProgress("Installation complete!");
            Thread.Sleep(1000);
            
            this.Invoke((MethodInvoker)delegate {
                lblResIdDetail.Text = string.Format("Restaurant ID: {0}\r\nBill Printer: {1}\r\nKOT Printer: {2}", validatedRestaurantId, selectedBill, selectedKot);
                ShowStep(4);
            });
        }
        catch (Exception ex)
        {
            this.Invoke((MethodInvoker)delegate {
                MessageBox.Show("Installation failed: " + ex.Message, "Error", MessageBoxButtons.OK, MessageBoxIcon.Error);
                isInstalling = false;
                btnBeginInstall.Enabled = true;
                btnBack.Enabled = true;
                btnCancel.Enabled = true;
            });
        }
    }

    private void ExtractResource(string resourceName, string outputPath)
    {
        // Read file stream from resources and write to output path
        using (Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(resourceName))
        {
            if (stream == null)
            {
                throw new Exception("Manifest resource not found: " + resourceName);
            }
            string dir = Path.GetDirectoryName(outputPath);
            if (!Directory.Exists(dir)) Directory.CreateDirectory(dir);
            
            using (FileStream fileStream = new FileStream(outputPath, FileMode.Create, FileAccess.Write))
            {
                stream.CopyTo(fileStream);
            }
        }
    }

    private void ExtractZip(string zipPath, string destDir)
    {
        System.IO.Compression.ZipFile.ExtractToDirectory(zipPath, destDir);
    }

    private void RunCommand(string file, string args)
    {
        RunCommand(file, args, false);
    }

    private void RunCommand(string file, string args, bool ignoreError)
    {
        ProcessStartInfo psi = new ProcessStartInfo();
        psi.FileName = file;
        psi.Arguments = args;
        psi.CreateNoWindow = true;
        psi.UseShellExecute = false;
        psi.RedirectStandardOutput = true;
        psi.RedirectStandardError = true;
        
        Process p = Process.Start(psi);
        string stdout = p.StandardOutput.ReadToEnd();
        string stderr = p.StandardError.ReadToEnd();
        p.WaitForExit();
        
        if (p.ExitCode != 0 && !ignoreError)
        {
            throw new Exception(string.Format("Command '{0} {1}' failed with code {2}.\nStdout: {3}\nStderr: {4}", file, args, p.ExitCode, stdout, stderr));
        }
    }

    private void RegisterUninstallKey(string appDir)
    {
        try
        {
            using (RegistryKey key = Registry.LocalMachine.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall", true))
            {
                if (key != null)
                {
                    using (RegistryKey appKey = key.CreateSubKey("PrinterBridge"))
                    {
                        appKey.SetValue("DisplayName", "Printer Bridge");
                        appKey.SetValue("UninstallString", string.Format("\"{0}\"", Path.Combine(appDir, "Uninstall.exe")));
                        appKey.SetValue("InstallLocation", appDir);
                        appKey.SetValue("Publisher", "Printer Bridge");
                        appKey.SetValue("DisplayVersion", "1.0.0");
                        appKey.SetValue("NoModify", 1, RegistryValueKind.DWord);
                        appKey.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                    }
                }
            }
        }
        catch {}
    }

    private void WriteToLog(string logsDir, string level, string message)
    {
        try
        {
            string logPath = Path.Combine(logsDir, "bridge.log");
            string timestamp = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss");
            string sanitized = message;
            if (validatedToken != null)
            {
                sanitized = message.Replace(validatedToken, "[REDACTED_TOKEN]");
            }
            File.AppendAllText(logPath, string.Format("[{0}] [{1}] {2}\r\n", timestamp, level.ToUpper(), sanitized));
        }
        catch {}
    }


    [STAThread]
    public static void Main()
    {
        try
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new PrinterBridgeSetup());
        }
        catch (Exception ex)
        {
            MessageBox.Show("Startup Error:\n\n" + ex.ToString(), "Printer Bridge Setup Error", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }
}

public static class NativeServiceInstaller
{
    private const uint SC_MANAGER_ALL_ACCESS = 0xF003F;
    private const uint SERVICE_ALL_ACCESS = 0xF01FF;
    private const uint SERVICE_WIN32_OWN_PROCESS = 0x00000010;
    private const uint SERVICE_AUTO_START = 0x00000002;
    private const uint SERVICE_ERROR_NORMAL = 0x00000001;
    private const uint SERVICE_CONTROL_STOP = 0x00000001;
    private const uint SERVICE_STOPPED = 0x00000001;
    private const uint SERVICE_RUNNING = 0x00000004;

    [DllImport("advapi32.dll", EntryPoint = "OpenSCManagerW", ExactSpelling = true, CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr OpenSCManager(string machineName, string databaseName, uint dwDesiredAccess);

    [DllImport("advapi32.dll", EntryPoint = "CreateServiceW", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateService(
        IntPtr hSCManager,
        string lpServiceName,
        string lpDisplayName,
        uint dwDesiredAccess,
        uint dwServiceType,
        uint dwStartType,
        uint dwErrorControl,
        string lpBinaryPathName,
        string lpLoadOrderGroup,
        IntPtr lpdwTagId,
        string lpDependencies,
        string lpServiceStartName,
        string lpPassword
    );

    [DllImport("advapi32.dll", EntryPoint = "OpenServiceW", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr OpenService(IntPtr hSCManager, string lpServiceName, uint dwDesiredAccess);

    [DllImport("advapi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool DeleteService(IntPtr hService);

    [DllImport("advapi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool ControlService(IntPtr hService, uint dwControl, ref SERVICE_STATUS lpServiceStatus);

    [DllImport("advapi32.dll", EntryPoint = "StartServiceW", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool StartService(IntPtr hService, int dwNumServiceArgs, string[] lpServiceArgVectors);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool CloseServiceHandle(IntPtr hSCObject);

    [DllImport("advapi32.dll", EntryPoint = "ChangeServiceConfig2W", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool ChangeServiceConfig2(IntPtr hService, uint dwInfoLevel, ref SERVICE_FAILURE_ACTIONS lpInfo);

    [StructLayout(LayoutKind.Sequential)]
    private struct SERVICE_STATUS
    {
        public uint dwServiceType;
        public uint dwCurrentState;
        public uint dwControlsAccepted;
        public uint dwWin32ExitCode;
        public uint dwServiceSpecificExitCode;
        public uint dwCheckPoint;
        public uint dwWaitHint;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SC_ACTION
    {
        public int Type; // 1 = SC_ACTION_RESTART
        public uint Delay; // 10000ms
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SERVICE_FAILURE_ACTIONS
    {
        public uint dwResetPeriod; // 86400
        [MarshalAs(UnmanagedType.LPWStr)]
        public string lpRebootMsg;
        [MarshalAs(UnmanagedType.LPWStr)]
        public string lpCommand;
        public uint cActions;
        public IntPtr lpsaActions;
    }

    public static bool InstallAndStartService(string serviceName, string displayName, string binPath)
    {
        IntPtr scm = OpenSCManager(null, null, SC_MANAGER_ALL_ACCESS);
        if (scm == IntPtr.Zero) return false;

        // Stop and delete existing service if present
        IntPtr oldSvc = OpenService(scm, serviceName, SERVICE_ALL_ACCESS);
        if (oldSvc != IntPtr.Zero)
        {
            SERVICE_STATUS status = new SERVICE_STATUS();
            ControlService(oldSvc, SERVICE_CONTROL_STOP, ref status);
            DeleteService(oldSvc);
            CloseServiceHandle(oldSvc);
            System.Threading.Thread.Sleep(1000);
        }

        string quotedBinPath = string.Format("\"{0}\"", binPath);
        IntPtr svc = CreateService(
            scm,
            serviceName,
            displayName,
            SERVICE_ALL_ACCESS,
            SERVICE_WIN32_OWN_PROCESS,
            SERVICE_AUTO_START,
            SERVICE_ERROR_NORMAL,
            quotedBinPath,
            null,
            IntPtr.Zero,
            null,
            null,
            null
        );

        if (svc == IntPtr.Zero)
        {
            CloseServiceHandle(scm);
            return false;
        }

        // Configure auto-restart on crash
        try
        {
            SC_ACTION action = new SC_ACTION();
            action.Type = 1; // SC_ACTION_RESTART
            action.Delay = 10000; // 10 seconds

            IntPtr actionsPtr = Marshal.AllocHGlobal(Marshal.SizeOf(action));
            try
            {
                Marshal.StructureToPtr(action, actionsPtr, false);
                SERVICE_FAILURE_ACTIONS fa = new SERVICE_FAILURE_ACTIONS();
                fa.dwResetPeriod = 86400;
                fa.lpRebootMsg = null;
                fa.lpCommand = null;
                fa.cActions = 1;
                fa.lpsaActions = actionsPtr;

                ChangeServiceConfig2(svc, 2, ref fa); // 2 = SERVICE_CONFIG_FAILURE_ACTIONS
            }
            finally
            {
                Marshal.FreeHGlobal(actionsPtr);
            }
        }
        catch {}

        StartService(svc, 0, null);
        CloseServiceHandle(svc);
        CloseServiceHandle(scm);
        return true;
    }
}

