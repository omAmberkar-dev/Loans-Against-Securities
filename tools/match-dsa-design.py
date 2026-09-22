from pathlib import Path
import re
ref=Path('D:/SAP Tool/SAP - DSA Application/src')
source=(ref/'main.jsx').read_text(encoding='utf-8')
login=source[source.index('const CAPTCHA_CHARS='):source.index('function ResetWorkspace')]
login=login.replace('function Login(', 'export function Login(').replace("api('/auth/login'", "api('/login'")
replacements={
'DSA Central':'LAS Central','Partner & payout operations':'Lending & collateral operations','Connected Partner Onboarding':'Connected Securities Lending',
'Simpler Onboarding.':'Simpler Lending.','Stronger Partnerships.':'Stronger Portfolios.',
'Guide every DSA partner from application to activation. Bring document reviews, clear ownership and commission processing into one connected workspace.':'Guide every customer from application to disbursement. Bring document reviews, collateral monitoring and loan servicing into one connected workspace.',
'From Application To Partner Payout':'From Application To Loan Servicing','Capture Partner Details':'Capture Customer Details',
"['03','Activate','Complete Agreement & Setup']":"['03','Pledge','Confirm Eligible Securities']",
"['04','Reward','Calculate & Review Commission']":"['04','Disburse','Approve & Service Loans']",
"['Operations',['Assigned Owners','Due Dates & Exceptions']]":"['Collateral',['Approved Securities','Daily LTV Monitoring']]",
"['Payouts',['Incentive Rules','Approval History']]":"['Servicing',['Receipt Allocation','Approval History']]",
'Partner Onboarding & Payout Operations':'Customer Onboarding & Lending Operations','DsaDemo!2026':'LasDemo!2026',
'SAP live · Postings reach DS4/100':'SAP live · Connected accounting',
}
for old,new in replacements.items():login=login.replace(old,new)
header="""import React, {useState, useEffect} from 'react';
import {ArrowRight, ShieldCheck, Eye, EyeOff, RefreshCw, AlertTriangle} from 'lucide-react';
import fsLogo from './fs-logo.png';
import {api, Field, Button} from './ui';
// Matches the DSA visual demo captcha; this is not a server-side security control.
const ErrorBox=({error})=>error?<div className="error" role="alert">{error}</div>:null;
"""
Path('src/login.jsx').write_text(header+login,encoding='utf-8')
styles=(ref/'login.css').read_text(encoding='utf-8')
# Establish DSA base values that precede its login stylesheet, without importing unrelated DSA styles.
base=""".login{display:grid;min-height:100vh}.login-pitch{display:flex;flex-direction:column;color:white;isolation:isolate}.login-pitch:before,.login-pitch:after{content:'';position:absolute;border-radius:50%;pointer-events:none;z-index:-1}.login-pitch .brand{padding:0}.login-pitch .brand strong{font-size:15px;letter-spacing:-.01em;color:white}.login-pitch .brand small{font-size:9px;letter-spacing:.03em;color:#d2e7ff;margin-top:4px}.pitch-body{position:relative;margin:auto 0}.pitch-body h1{font-size:clamp(30px,3.9vw,52px);font-weight:800;letter-spacing:-.5px;color:white}.login-kicker{font-size:11px;letter-spacing:.02em;font-weight:700}.login-pitch footer{align-items:center;position:relative;letter-spacing:.02em;font-size:9.5px}.login-card h2{font-size:27px;letter-spacing:-.3px}.login-card .field>span{font-size:12.5px}.login-card input{font-size:13px}.login-rule{width:100%;border-radius:0}.login-flow{display:block}.login-flow ol li small{color:#ffffffc7}.password-control{position:relative}.password-control input{padding-right:45px}.password-control button{position:absolute;right:10px;top:13px;background:transparent;color:#58779e;display:flex}.captcha-row{display:flex;align-items:center;gap:10px}.captcha-row input{min-width:0}.captcha{flex:none;display:flex;align-items:center;gap:2px;padding:3px 3px 3px 0;background:#eef3f9;border:1px solid #dbe4ee;border-radius:6px;user-select:none}.captcha-art{display:block;width:150px;height:42px}.captcha-refresh{display:grid;place-items:center;padding:6px;border:0;border-radius:5px;background:transparent;color:#5b7795}.captcha-refresh:hover{background:#dfe9f4}.login-card>.button{width:100%;font-size:13px;font-weight:600}.login-note{font-size:11.5px}.demo-login>span{font-size:11px;font-weight:650}.login-card .demo-login{margin-top:0}.login-card .demo-login>small{display:block}.login-capabilities small{color:#fff}.login-card .error{margin-top:12px}.login-card .field>span>b{color:#bf515d;font-weight:400}
"""
dark="""
:root[data-theme='dark'] .login-panel{background:linear-gradient(180deg,#0d1724,#14212f)}
:root[data-theme='dark'] .login-card{background:var(--surface);box-shadow:0 22px 60px #0005}
:root[data-theme='dark'] .login-card h2,:root[data-theme='dark'] .login-card .field>span{color:var(--navy)}
:root[data-theme='dark'] .login-card>p,:root[data-theme='dark'] .login-note{color:var(--muted)}
:root[data-theme='dark'] .login-card input{background:var(--sunk);border-color:var(--line)}
:root[data-theme='dark'] .login-rule{background:var(--line)}
@media(max-width:900px){.login-pitch{display:flex}.login-panel{min-height:auto}.login-kicker{display:block}.login-pitch .brand{padding:0}.login-pitch footer{display:none}}
"""
Path('src/login.css').write_text(base+styles+dark,encoding='utf-8')
p=Path('src/main.jsx');s=p.read_text(encoding='utf-8');a=s.index('function Login(');b=s.index('function App()',a);s=s[:a]+s[b:]
s=s.replace('import "./styles.css";', 'import "./styles.css";\nimport "./login.css";\nimport "./shell.css";\nimport "./reports.css";\nimport {Login} from "./login";\nimport {Reports} from "./reports";')
a=s.index('  function reports()');b=s.index('  function settings()',a)
coverage=s[s.index('<div className="coverage">',a):s.index('</Panel>',s.index('<div className="coverage">',a))]
Path('src/workbook-coverage.jsx').write_text("import React from 'react';\nimport {CheckCircle2,AlertTriangle} from 'lucide-react';\nexport function WorkbookCoverage(){return ("+coverage+");}\n",encoding='utf-8')
s=s[:a]+'''  function reports() {
    return <Reports data={data} report={tab} setReport={setTab} customerRows={customerRows} proposalRows={proposalRows} loanRows={loanRows} collateralRows={colRows} customerColumns={cc} proposalColumns={mc} loanColumns={lc} collateralColumns={cols} open={setModal}/>;
  }
'''+s[b:]
# Support DSA's mobile drawer in addition to its desktop hover rail.
s=s.replace('  LayoutDashboard,','  Menu,\n  LayoutDashboard,',1)
s=s.replace('function App() {','function App() {\n  const [sidebarOpen,setSidebarOpen]=useState(false);',1)
s=s.replace('const go = (p) => {','const go = (p) => {\n    setSidebarOpen(false);',1)
s=s.replace('<aside className="sidebar">','{sidebarOpen&&<button className="sidebar-backdrop" aria-label="Close navigation" onClick={()=>setSidebarOpen(false)}/>}\n      <aside id="workspace-navigation" className={"sidebar"+(sidebarOpen?" open":"")}>')
s=s.replace('<div className="breadcrumb">','<button className="icon-button mobile-menu" aria-label="Toggle navigation" aria-controls="workspace-navigation" aria-expanded={sidebarOpen} onClick={()=>setSidebarOpen(!sidebarOpen)}><Menu size={20}/></button>\n          <div className="breadcrumb">',1)
p.write_text(s,encoding='utf-8')
