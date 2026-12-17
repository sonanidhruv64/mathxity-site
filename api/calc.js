// Mathxity calculator pages: 20 free calculators, server-rendered for Google,
// instant local calculation in the browser + optional AI step-by-step via /api/chat.
const SITE = 'https://mathxity.com';
const esc = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

// ---- shared helpers (also serialized into the page) ----
function fmt(n){ if(!isFinite(n)) return String(n); if(Math.abs(n-Math.round(n))<1e-10) return String(Math.round(n)); return String(Math.round(n*1e6)/1e6); }
function gcd(a,b){ a=Math.abs(a); b=Math.abs(b); while(b){ var t=a%b; a=b; b=t; } return a||1; }
function evalExpr(expr,x){
  var s=String(expr).toLowerCase().replace(/\s+/g,'')
    .replace(/(\d)(x|\(|sin|cos|tan|sqrt|exp|log|ln|abs|pi)/g,'$1*$2')
    .replace(/(x|\))(\d|\(|x)/g,'$1*$2');
  var i=0;
  function peek(){return s[i];}
  function parseExpr(){var v=parseTerm();while(peek()==='+'||peek()==='-'){var op=s[i++];var r=parseTerm();v=op==='+'?v+r:v-r;}return v;}
  function parseTerm(){var v=parsePow();while(peek()==='*'||peek()==='/'){var op=s[i++];var r=parsePow();v=op==='*'?v*r:v/r;}return v;}
  function parsePow(){var v=parseUnary();if(peek()==='^'){i++;v=Math.pow(v,parsePow());}return v;}
  function parseUnary(){if(peek()==='-'){i++;return -parseUnary();}if(peek()==='+'){i++;return parseUnary();}return parseAtom();}
  function parseAtom(){
    if(peek()==='('){i++;var v=parseExpr();if(peek()!==')')throw new Error('Missing )');i++;return v;}
    var m=s.slice(i).match(/^(sin|cos|tan|sqrt|exp|log|ln|abs)/);
    if(m){i+=m[1].length;var a=parseAtom();
      return {sin:Math.sin,cos:Math.cos,tan:Math.tan,sqrt:Math.sqrt,exp:Math.exp,log:Math.log10,ln:Math.log,abs:Math.abs}[m[1]](a);}
    if(s.startsWith('pi',i)){i+=2;return Math.PI;}
    if(peek()==='x'){i++;return x;}
    if(peek()==='e'){i++;return Math.E;}
    var n=s.slice(i).match(/^\d*\.?\d+/);
    if(n){i+=n[0].length;return parseFloat(n[0]);}
    throw new Error('Use numbers, x, + - * / ^ ( ) and sin cos tan sqrt exp log ln pi e.');
  }
  var v=parseExpr();
  if(i<s.length) throw new Error('Could not read that function — check the expression.');
  return v;
}
function erf(x){ var s=x<0?-1:1; x=Math.abs(x); var t=1/(1+0.3275911*x);
  var y=1-((((1.061405429*t-1.453152027)*t+1.421413741)*t-0.284496736)*t+0.254829592)*t*Math.exp(-x*x); return s*y; }
function nums(str){ return String(str).split(/[\s,;]+/).filter(Boolean).map(Number); }

// ---- calculators: values -> {steps:[...], answer} ----
const CALC = {
'integral-calculator': function(v){ var a=+v.a,b=+v.b,n=2000,h=(b-a)/n,sum=evalExpr(v.f,a)+evalExpr(v.f,b);
  for(var i=1;i<n;i++) sum+=evalExpr(v.f,a+i*h)*(i%2?4:2);
  var ans=sum*h/3;
  return {steps:['Given: definite integral of f(x) = '+v.f+' from x = '+a+' to x = '+b+'.','Step 1: Use the Fundamental Theorem of Calculus — area under the curve between the limits.','Step 2: Simpson numerical integration with 2000 slices gives the signed area.','Remember: below-axis area counts negative. For an indefinite integral, tap AI steps.'],
  answer:'∫ from '+a+' to '+b+' of ('+v.f+') dx ≈ '+fmt(ans)}; },
'derivative-calculator': function(v){ var x=+v.x,h=1e-6;
  var d=(evalExpr(v.f,x+h)-evalExpr(v.f,x-h))/(2*h), fx=evalExpr(v.f,x);
  return {steps:['Given: f(x) = '+v.f+', find f′('+x+').','Step 1: f('+x+') = '+fmt(fx)+'.','Step 2: Slope of the tangent line at x = '+x+' is f′('+x+').','Tangent line: y = '+fmt(fx)+' + '+fmt(d)+'(x − '+x+').','Remember: tap AI steps for the symbolic derivative f′(x) with full working.'],
  answer:'f′('+x+') ≈ '+fmt(d)}; },
'quadratic-equation-solver': function(v){ var a=+v.a,b=+v.b,c=+v.c; if(!a) throw new Error('a cannot be 0.');
  var D=b*b-4*a*c, vx=-b/(2*a), vy=a*vx*vx+b*vx+c, ans;
  if(D>0) ans='x = '+fmt((-b+Math.sqrt(D))/(2*a))+' or x = '+fmt((-b-Math.sqrt(D))/(2*a));
  else if(D===0) ans='x = '+fmt(vx)+' (repeated root)';
  else ans='x = '+fmt(vx)+' ± '+fmt(Math.sqrt(-D)/(2*Math.abs(a)))+'i (complex roots)';
  return {steps:['Given: '+a+'x² + '+b+'x + '+c+' = 0.','Step 1: Discriminant D = b² − 4ac = '+fmt(D)+'.','Step 2: x = (−b ± √D) / 2a.','Vertex: ('+fmt(vx)+', '+fmt(vy)+').','Remember: D > 0 → 2 real roots, D = 0 → 1, D < 0 → complex.'], answer:ans}; },
'fraction-calculator': function(v){ var a=+v.a,b=+v.b,c=+v.c,d=+v.d,op=v.op||'+'; if(!b||!d) throw new Error('Denominator cannot be 0.');
  var n,dn; if(op==='+'){n=a*d+c*b;dn=b*d;} else if(op==='-'){n=a*d-c*b;dn=b*d;}
  else if(op==='*'){n=a*c;dn=b*d;} else { if(!c) throw new Error('Cannot divide by zero fraction.'); n=a*d;dn=b*c; }
  var g=gcd(n,dn); n/=g; dn/=g; if(dn<0){n=-n;dn=-dn;}
  return {steps:['Given: '+a+'/'+b+' '+op+' '+c+'/'+d+'.','Step 1: Common denominator / flip-and-multiply for division.','Step 2: Simplify by dividing top and bottom by '+g+'.','Remember: only add numerators after denominators match.'],
  answer:a+'/'+b+' '+op+' '+c+'/'+d+' = '+n+'/'+dn+' = '+fmt(n/dn)}; },
'limit-calculator': function(v){ var a=+v.a, vals=[1e-3,1e-5,1e-7].map(function(h){return [evalExpr(v.f,a-h),evalExpr(v.f,a+h)];});
  var L=vals[2][0],R=vals[2][1];
  return {steps:['Given: limit of f(x) = '+v.f+' as x → '+a+'.','Step 1: From the left, f approaches '+fmt(L)+'.','Step 2: From the right, f approaches '+fmt(R)+'.',
  Math.abs(L-R)<1e-4?'Step 3: Both sides agree, so the limit exists.':'Step 3: Sides disagree — limit may not exist (check with AI steps).','Remember: the limit is the value approached, not always f(a).'],
  answer:'lim x→'+a+' ('+v.f+') ≈ '+fmt((L+R)/2)}; },
'system-of-equations-solver': function(v){ var a=+v.a,b=+v.b,c=+v.c,d=+v.d,e=+v.e,f=+v.f,det=a*e-b*d;
  if(!det) throw new Error('No unique solution (lines are parallel or identical).');
  var x=(c*e-b*f)/det, y=(a*f-c*d)/det;
  return {steps:['Given: '+a+'x + '+b+'y = '+c+' and '+d+'x + '+e+'y = '+f+'.','Step 1: Eliminate one variable (or use determinants, det = '+fmt(det)+').','Step 2: Substitute back to find the other variable.','Check: '+a+'('+fmt(x)+') + '+b+'('+fmt(y)+') = '+fmt(a*x+b*y)+'.','Remember: on the SAT, adding equations often beats substitution.'],
  answer:'x = '+fmt(x)+',  y = '+fmt(y)}; },
'factoring-calculator': function(v){ var a=+v.a,b=+v.b,c=+v.c; if(!a) throw new Error('a cannot be 0.');
  var D=b*b-4*a*c; if(D<0) return {steps:['Given: '+a+'x² + '+b+'x + '+c+'.','Discriminant D = '+fmt(D)+' < 0.','Remember: negative discriminant means no real factors.'],answer:'No real factorization (complex roots)'};
  var r1=(-b+Math.sqrt(D))/(2*a), r2=(-b-Math.sqrt(D))/(2*a);
  return {steps:['Given: '+a+'x² + '+b+'x + '+c+'.','Step 1: Roots from the quadratic formula: x = '+fmt(r1)+' and x = '+fmt(r2)+'.','Step 2: Write as a(x − r₁)(x − r₂).','Remember: set each factor to zero to get the roots.'],
  answer:a+'x² + '+b+'x + '+c+' = '+a+'(x '+(r1<0?'+ '+fmt(-r1):'− '+fmt(r1))+')(x '+(r2<0?'+ '+fmt(-r2):'− '+fmt(r2))+')'}; },
'slope-calculator': function(v){ var x1=+v.x1,y1=+v.y1,x2=+v.x2,y2=+v.y2;
  if(x1===x2) return {steps:['Given: ('+x1+', '+y1+') and ('+x2+', '+y2+').','Same x-value: vertical line.','Remember: vertical lines have undefined slope.'],answer:'Slope undefined, line x = '+x1};
  var m=(y2-y1)/(x2-x1), bb=y1-m*x1, dist=Math.hypot(x2-x1,y2-y1);
  return {steps:['Given: ('+x1+', '+y1+') and ('+x2+', '+y2+').','Step 1: m = (y₂ − y₁)/(x₂ − x₁) = '+fmt(m)+'.','Step 2: y-intercept b = y₁ − m·x₁ = '+fmt(bb)+'.','Distance = '+fmt(dist)+', midpoint = ('+fmt((x1+x2)/2)+', '+fmt((y1+y2)/2)+').','Remember: parallel lines have equal slopes.'],
  answer:'Slope m = '+fmt(m)+',  line: y = '+fmt(m)+'x + '+fmt(bb)}; },
'standard-deviation-calculator': function(v){ var xs=nums(v.data); if(xs.length<2) throw new Error('Enter at least 2 numbers.');
  var mean=xs.reduce(function(s,x){return s+x;},0)/xs.length;
  var ss=xs.reduce(function(s,x){return s+(x-mean)*(x-mean);},0);
  var pop=Math.sqrt(ss/xs.length), samp=Math.sqrt(ss/(xs.length-1));
  var sorted=xs.slice().sort(function(p,q){return p-q;});
  return {steps:['Given: '+xs.length+' values: '+xs.join(', ')+'.','Step 1: Mean = '+fmt(mean)+'.','Step 2: Sum of squared deviations = '+fmt(ss)+'.','Median = '+fmt(sorted.length%2?sorted[(sorted.length-1)/2]:(sorted[sorted.length/2-1]+sorted[sorted.length/2])/2)+', range = '+fmt(sorted[sorted.length-1]-sorted[0])+'.','Remember: sample σ divides by n−1; population σ divides by n.'],
  answer:'Population σ = '+fmt(pop)+'   ·   Sample s = '+fmt(samp)}; },
'matrix-calculator': function(v){ var a=+v.a,b=+v.b,c=+v.c,d=+v.d,det=a*d-b*c,tr=a+d;
  var inv=det?('['+fmt(d/det)+', '+fmt(-b/det)+'; '+fmt(-c/det)+', '+fmt(a/det)+']'):'does not exist (det = 0)';
  var disc=tr*tr-4*det, eig=disc>=0?fmt((tr+Math.sqrt(disc))/2)+' and '+fmt((tr-Math.sqrt(disc))/2):fmt(tr/2)+' ± '+fmt(Math.sqrt(-disc)/2)+'i';
  return {steps:['Given: A = ['+a+', '+b+'; '+c+', '+d+'].','Step 1: Determinant = ad − bc = '+fmt(det)+'.','Step 2: Trace = a + d = '+fmt(tr)+'.','Eigenvalues: '+eig+'.','Remember: inverse exists only when det ≠ 0.'],
  answer:'det = '+fmt(det)+'   ·   A⁻¹ = '+inv}; },
'z-score-calculator': function(v){ var x=+v.x,mu=+v.mu,sig=+v.sigma; if(!sig) throw new Error('σ cannot be 0.');
  var z=(x-mu)/sig, pct=50*(1+erf(z/Math.SQRT2));
  return {steps:['Given: x = '+x+', mean μ = '+mu+', σ = '+sig+'.','Step 1: z = (x − μ)/σ = ('+x+' − '+mu+')/'+sig+'.','Step 2: Percentile from the normal curve ≈ '+fmt(pct)+'%.','Remember: 68-95-99.7 rule — 95% lies within 2σ.'],
  answer:'z = '+fmt(z)+'  (≈ '+fmt(pct)+'th percentile)'}; },
'logarithm-calculator': function(v){ var base=+v.base,val=+v.value;
  if(base<=0||base===1||val<=0) throw new Error('Need base > 0, base ≠ 1, value > 0.');
  var ans=Math.log(val)/Math.log(base);
  return {steps:['Given: log base '+base+' of '+val+'.','Step 1: Change of base: ln('+val+') / ln('+base+').','Step 2: Check: '+base+'^'+fmt(ans)+' = '+fmt(Math.pow(base,ans))+'.','Remember: log asks “what power gives this number?”'],
  answer:'log_'+base+'('+val+') = '+fmt(ans)}; },
'polynomial-long-division': function(v){ var p=nums(v.p),q=nums(v.q);
  if(p.length<q.length||!q[0]) throw new Error('Dividend degree must be ≥ divisor degree, leading coefficient ≠ 0.');
  var r=p.slice(), quot=[];
  for(var i=0;i<=p.length-q.length;i++){ var coef=r[i]/q[0]; quot.push(coef);
    for(var j=0;j<q.length;j++) r[i+j]-=coef*q[j]; }
  var rem=r.slice(p.length-q.length+1);
  return {steps:['Given: coefficients '+p.join(', ')+' divided by '+q.join(', ')+' (highest power first).','Step 1: Divide leading terms, multiply, subtract — repeat.','Step 2: Remainder coefficients: '+(rem.length?rem.map(fmt).join(', '):'0')+'.','Remember: remainder of P(x)÷(x−a) is P(a).'],
  answer:'Quotient coefficients: '+quot.map(fmt).join(', ')+'   ·   Remainder: '+(rem.length?rem.map(fmt).join(', '):'0')}; },
'partial-fractions-calculator': function(v){ var a=+v.a,b=+v.b,r=+v.r,s=+v.s;
  if(r===s) throw new Error('Roots r and s must be different.');
  var A=(a*r+b)/(r-s), B=(a*s+b)/(s-r);
  return {steps:['Given: ('+a+'x + '+b+') / ((x − '+r+')(x − '+s+')).','Step 1: Write as A/(x − '+r+') + B/(x − '+s+').','Step 2: Cover-up method: A = '+fmt(A)+', B = '+fmt(B)+'.','Remember: this form makes the integral easy: A·ln|x−r| + B·ln|x−s|.'],
  answer:fmt(A)+'/(x '+(r<0?'+ '+fmt(-r):'− '+fmt(r))+') '+(B<0?'− '+fmt(-B):'+ '+fmt(B))+'/(x '+(s<0?'+ '+fmt(-s):'− '+fmt(s))+')'}; },
'taylor-series-calculator': function(v){ var fn=(v.fn||'exp').toLowerCase(), n=Math.min(12,Math.max(1,parseInt(v.n)||5)), x=+v.x||0, terms=[], sum=0, fact=1;
  for(var k=0;k<n;k++){ if(k>0) fact*=k; var c;
    if(fn==='sin') c=(k%2===0)?0:((k%4===1)?1:-1)/fact;
    else if(fn==='cos') c=(k%2===1)?0:((k%4===0)?1:-1)/fact;
    else if(fn==='ln') c=(k===0)?0:((k%2===1)?1:-1)/k;
    else c=1/fact;
    if(c!==0){ terms.push(fmt(c)+'x^'+k); sum+=c*Math.pow(x,k); } }
  return {steps:['Given: '+fn+' series at 0, '+n+' terms, x = '+x+'.','Step 1: Maclaurin coefficients f⁽ᵏ⁾(0)/k!.','Step 2: Sum the first '+n+' terms at x = '+x+'.','Remember: more terms = better accuracy near 0.'],
  answer:fn+'(x) ≈ '+terms.join(' + ')+'   →   at x='+x+': ≈ '+fmt(sum)}; },
'triangle-solver': function(v){ var a=+v.a,b=+v.b,c=+v.c;
  if(a+b<=c||a+c<=b||b+c<=a) throw new Error('Those sides cannot form a triangle.');
  var A=Math.acos((b*b+c*c-a*a)/(2*b*c))*180/Math.PI;
  var B=Math.acos((a*a+c*c-b*b)/(2*a*c))*180/Math.PI, C=180-A-B;
  var s=(a+b+c)/2, area=Math.sqrt(s*(s-a)*(s-b)*(s-c));
  return {steps:['Given: sides '+a+', '+b+', '+c+'.','Step 1: Law of cosines for each angle.','Step 2: Heron formula for area, s = '+fmt(s)+'.','Remember: angles always sum to 180°.'],
  answer:'Angles ≈ '+fmt(A)+'°, '+fmt(B)+'°, '+fmt(C)+'°   ·   Area ≈ '+fmt(area)+'   ·   Perimeter = '+fmt(a+b+c)}; },
'percentage-calculator': function(v){ var part=+v.part,whole=+v.whole,old=+v.old,newv=+v.newv;
  if(!whole||!old) throw new Error('Whole / old value cannot be 0.');
  return {steps:['Given: part '+part+' of whole '+whole+'; change from '+old+' to '+newv+'.','Step 1: Percent = part/whole × 100.','Step 2: % change = (new − old)/old × 100.','Remember: divide by the original, never the new value.'],
  answer:part+' is '+fmt(part/whole*100)+'% of '+whole+'   ·   Change '+old+' → '+newv+' = '+fmt((newv-old)/old*100)+'%'}; },
'linear-regression-calculator': function(v){ var pts=String(v.points).split(/;/).map(function(p){return nums(p);}).filter(function(p){return p.length>=2;});
  if(pts.length<2) throw new Error('Enter points like 1,2; 2,4; 3,5');
  var n=pts.length,mx=pts.reduce(function(s,p){return s+p[0];},0)/n,my=pts.reduce(function(s,p){return s+p[1];},0)/n;
  var sxy=0,sxx=0,syy=0; pts.forEach(function(p){sxy+=(p[0]-mx)*(p[1]-my);sxx+=(p[0]-mx)*(p[0]-mx);syy+=(p[1]-my)*(p[1]-my);});
  if(!sxx) throw new Error('All x values are the same.');
  var slope=sxy/sxx, inter=my-slope*mx, r=sxy/Math.sqrt(sxx*syy||1), pred=slope*(+v.x||0)+inter;
  return {steps:['Given: '+n+' points. Mean x = '+fmt(mx)+', mean y = '+fmt(my)+'.','Step 1: Slope = Σ(x−x̄)(y−ȳ)/Σ(x−x̄)² = '+fmt(slope)+'.','Step 2: Intercept = ȳ − slope·x̄ = '+fmt(inter)+'. Correlation r = '+fmt(r)+'.','Remember: correlation ≠ causation.'],
  answer:'ŷ = '+fmt(slope)+'x + '+fmt(inter)+'   ·   predict x='+(+v.x||0)+' → ŷ ≈ '+fmt(pred)}; },
'word-problem-solver': function(v){ return {steps:['Given: your word problem (below).','Step 1: Tap “AI step-by-step” — Mathxity translates words → equation: is → =, of → ×, per → ÷.','Step 2: Define x, solve, then answer the exact question asked.','Remember: check units and whether the answer makes sense.'],
  answer:'Use AI step-by-step below for the full solution'}; },
'stoichiometry-calculator': function(v){ var M={H:1.008,He:4.003,Li:6.94,Be:9.012,B:10.81,C:12.011,N:14.007,O:15.999,F:18.998,Ne:20.18,Na:22.99,Mg:24.305,Al:26.982,Si:28.085,P:30.974,S:32.06,Cl:35.45,K:39.098,Ca:40.078,Fe:55.845,Cu:63.546,Zn:65.38,Br:79.904,Ag:107.87,I:126.9,Ba:137.33,Pb:207.2};
  var formula=String(v.formula||'').trim(), grams=+v.grams, total=0, parts=[], re=/([A-Z][a-z]?)(\d*)/g, m, matched='';
  while((m=re.exec(formula))){ if(!m[1]) continue; if(!M[m[1]]) throw new Error('Unknown element: '+m[1]);
    var cnt=m[2]?+m[2]:1; total+=M[m[1]]*cnt; parts.push(m[1]+'×'+cnt+' = '+fmt(M[m[1]]*cnt)); matched+=m[0]; }
  if(!total||matched!==formula) throw new Error('Enter a formula like H2O, CO2, Ca(OH)2 is not supported — use CaO2H2 style.');
  return {steps:['Given: '+formula+', mass = '+grams+' g.','Step 1: Molar mass parts: '+parts.join(', ')+'.','Step 2: Moles = grams ÷ molar mass.','Remember: 1 mole = 6.022×10²³ particles.'],
  answer:'Molar mass of '+formula+' = '+fmt(total)+' g/mol   ·   '+grams+' g = '+fmt(grams/total)+' mol'}; }
};

// slug, title, formula, intro, fields[[id,label,default]], exampleQ, exampleA, tip, aiTemplate, topicLink
const PAGES = [
['integral-calculator','Integral Calculator','∫ₐᵇ f(x) dx = F(b) − F(a)','Solve definite integrals instantly and get AI step-by-step working for indefinite integrals, substitution and integration by parts.',[['f','Function f(x)','x^2'],['a','From a','0'],['b','To b','3']],'∫₀³ x² dx','[x³/3]₀³ = 27/3 = 9','Power rule: ∫xⁿdx = xⁿ⁺¹/(n+1) + C.','Integrate {f} dx, definite integral from {a} to {b}, step by step','/topics/definite-integrals-ftc/'],
['derivative-calculator','Derivative Calculator','d/dx xⁿ = n·xⁿ⁻¹','Find derivatives with the power, product, quotient and chain rules — instant tangent slope plus AI symbolic steps.',[['f','Function f(x)','x^3+2x'],['x','At x =','2']],'Derivative of x³+2x','3x²+2, so at x=2 slope = 14','Chain rule: outside derivative, keep inside, times inside derivative.','Find the derivative of {f} step by step','/topics/derivative-power-rule/'],
['quadratic-equation-solver','Quadratic Equation Solver','x = (−b ± √(b² − 4ac)) / 2a','Solve any quadratic ax²+bx+c=0: roots, discriminant and vertex, with step-by-step working.',[['a','a','1'],['b','b','-5'],['c','c','6']],'Solve x²−5x+6=0','x = 3 or x = 2','Check the discriminant first: positive = 2 real roots.','Solve {a}x^2 + {b}x + {c} = 0 step by step','/topics/quadratic-formula/'],
['fraction-calculator','Fraction Calculator','a/b + c/d = (ad + bc) / bd','Add, subtract, multiply and divide fractions and simplify to lowest terms instantly.',[['a','Numerator 1','2'],['b','Denominator 1','3'],['op','Operation + - * /','+'],['c','Numerator 2','1'],['d','Denominator 2','4']],'2/3 + 1/4','8/12 + 3/12 = 11/12','Common denominator first for + and −.','Calculate {a}/{b} {op} {c}/{d} step by step','/topics/fractions-operations/'],
['limit-calculator','Limit Calculator','lim x→a f(x): value approached','Evaluate limits from both sides, including 0/0 forms, with AI steps for factoring and L’Hôpital.',[['f','Function f(x)','(x^2-4)/(x-2)'],['a','x approaches','2']],'lim x→2 (x²−4)/(x−2)','Factor: (x+2) → 4','Factor and cancel 0/0 forms.','Find the limit of {f} as x approaches {a} step by step','/topics/limits/'],
['system-of-equations-solver','System of Equations Solver','Solve by substitution or elimination','Solve two linear equations for x and y instantly, with a check and step-by-step method.',[['a','Eq1: a·x','1'],['b','Eq1: b·y','1'],['c','Eq1: = c','10'],['d','Eq2: d·x','1'],['e','Eq2: e·y','-1'],['f','Eq2: = f','4']],'x+y=10 and x−y=4','Add: 2x=14 → x=7, y=3','Adding equations often beats substitution on the SAT.','Solve the system {a}x+{b}y={c} and {d}x+{e}y={f} step by step','/topics/systems-of-equations/'],
['factoring-calculator','Factoring Calculator','x²+bx+c = (x+p)(x+q), p+q=b, pq=c','Factor quadratics and find roots instantly, with the sum-product method explained.',[['a','a','1'],['b','b','7'],['c','c','12']],'Factor x²+7x+12','(x+3)(x+4)','Need p+q=b and pq=c.','Factor {a}x^2+{b}x+{c} step by step','/topics/factoring-quadratics/'],
['slope-calculator','Slope Calculator','m = (y₂ − y₁) / (x₂ − x₁)','Slope, line equation, distance and midpoint between two points — all in one.',[['x1','x₁','1'],['y1','y₁','2'],['x2','x₂','5'],['y2','y₂','10']],'Slope through (1,2) and (5,10)','m = 8/4 = 2, line y = 2x','Rise over run — same point order top and bottom.','Find slope and line equation through ({x1},{y1}) and ({x2},{y2}) step by step','/topics/slope-formula/'],
['standard-deviation-calculator','Standard Deviation Calculator','σ = √(average of squared deviations)','Mean, median, range, population and sample standard deviation from your data list.',[['data','Numbers (comma separated)','2,4,4,4,5,5,7,9']],'σ of 2,4,4,4,5,5,7,9','Mean 5, population σ = 2','Sample divides by n−1; population by n.','Find mean and standard deviation of {data} step by step','/topics/standard-deviation/'],
['matrix-calculator','Matrix Calculator','det = ad − bc · A⁻¹ = 1/det · [d, −b; −c, a]','2×2 matrix determinant, inverse, trace and eigenvalues instantly.',[['a','a (top-left)','2'],['b','b (top-right)','1'],['c','c (bottom-left)','1'],['d','d (bottom-right)','2']],'Inverse of [2,1;1,2]','det=3, A⁻¹ = [2/3,−1/3;−1/3,2/3]','Inverse exists only when det ≠ 0.','For matrix [{a},{b};{c},{d}] find determinant, inverse and eigenvalues step by step','/topics/systems-of-equations/'],
['z-score-calculator','Z-Score Calculator','z = (x − μ) / σ','Convert any value to a z-score and percentile using the normal distribution.',[['x','Value x','130'],['mu','Mean μ','100'],['sigma','Standard deviation σ','15']],'μ=100, σ=15, x=130','z = 2, about the 97.7th percentile','68-95-99.7 rule: 95% within 2σ.','Find z-score and percentile for x={x}, mean {mu}, standard deviation {sigma} step by step','/topics/normal-distribution/'],
['logarithm-calculator','Logarithm Calculator','log_b(v) = ln v / ln b','Logarithms in any base — log, ln and change of base, with a check step.',[['base','Base','2'],['value','Value','32']],'log₂ 32','5, because 2⁵ = 32','Log means: what power gives this number?','Calculate log base {base} of {value} step by step','/topics/logarithm-rules/'],
['polynomial-long-division','Polynomial Long Division Calculator','Remainder of P(x) ÷ (x−a) is P(a)','Divide polynomials by coefficients and get quotient and remainder instantly.',[['p','Dividend coefficients','1,0,-4'],['q','Divisor coefficients','1,-2']],'(x²−4) ÷ (x−2)','x+2, remainder 0','If P(a)=0 then (x−a) is a factor.','Divide polynomial with coefficients {p} by coefficients {q} step by step','/topics/polynomial-division/'],
['partial-fractions-calculator','Partial Fractions Calculator','(ax+b)/((x−r)(x−s)) = A/(x−r) + B/(x−s)','Split a rational function into partial fractions with the cover-up method — ready to integrate.',[['a','a (numerator ax+b)','1'],['b','b','3'],['r','Root r','1'],['s','Root s','-2']],'(x+3)/((x−1)(x+2))','(4/3)/(x−1) − (1/3)/(x+2)','Cover-up: plug each root in to get A and B.','Partial fractions of ({a}x+{b})/((x-{r})(x-{s})) step by step','/topics/definite-integrals-ftc/'],
['taylor-series-calculator','Taylor Series Calculator','f(x) = Σ f⁽ⁿ⁾(0) xⁿ / n!','Maclaurin series for eˣ, sin x, cos x and ln(1+x), with numeric approximation.',[['fn','Function: exp, sin, cos or ln','exp'],['n','Number of terms','5'],['x','Evaluate at x =','1']],'eˣ first 5 terms at x=1','1+1+1/2+1/6+1/24 ≈ 2.708','More terms = better accuracy near 0.','Taylor series of {fn} with {n} terms, evaluate at x={x}, step by step','/topics/taylor-series/'],
['triangle-solver','Triangle Solver','c² = a² + b² − 2ab·cos C','Solve any triangle from three sides: all angles, area and perimeter.',[['a','Side a','3'],['b','Side b','4'],['c','Side c','5']],'Sides 3, 4, 5','Angles ≈ 36.9°, 53.1°, 90°; area 6','Angles always sum to 180°.','Solve triangle with sides {a}, {b}, {c} step by step','/topics/law-of-cosines/'],
['percentage-calculator','Percentage Calculator','% change = (new − old) / old × 100','Percent of a number and percent increase/decrease, SAT-style.',[['part','Part','30'],['whole','Whole','150'],['old','Old value','80'],['newv','New value','100']],'20% of 150; $80 → $100','30; 25% increase','Divide by the original, never the new value.','{part} is what percent of {whole}? Percent change from {old} to {newv}? Step by step','/topics/percent-change/'],
['linear-regression-calculator','Linear Regression Calculator','ŷ = a + bx · slope = change in y per unit x','Line of best fit, correlation and prediction from your data points.',[['points','Points x,y separated by ;','1,2; 2,4; 3,5; 4,8'],['x','Predict at x =','5']],'Points (1,2),(2,4),(3,5),(4,8)','ŷ ≈ 1.9x + 0, predict x=5 → 9.5','Predicted vs actual: residual = actual − predicted.','Linear regression for points {points}, predict at x={x}, step by step','/topics/linear-regression/'],
['word-problem-solver','Word Problem Solver','Words → equation: is → =, of → ×, per → ÷','Paste any math word problem — algebra, percents, rates, SAT — and get Given → steps → boxed answer.',[['problem','Your word problem','5 more than twice a number is 17. Find the number.']],'5 more than twice a number is 17','2x+5=17 → x=6','Define x, write the equation, answer the question asked.','Solve this word problem step by step: {problem}','/topics/sat-word-problems/'],
['stoichiometry-calculator','Stoichiometry Calculator','moles = grams ÷ molar mass','Molar mass and moles from a chemical formula — H2O, CO2, NaCl and more.',[['formula','Chemical formula','H2O'],['grams','Mass in grams','36']],'Molar mass of H2O, 36 g','18.015 g/mol, so 36 g ≈ 2 mol','1 mole = 6.022×10²³ particles.','Stoichiometry: molar mass of {formula} and moles in {grams} grams, step by step','/topics/percent-of-a-number/']
];

const CSS = `body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;color:#111827;background:#fff;line-height:1.65}
.wrap{max-width:820px;margin:0 auto;padding:24px 20px 64px}header{border-bottom:1px solid #e5e7eb;padding:14px 20px;display:flex;gap:18px;flex-wrap:wrap}
header a{color:#2563eb;text-decoration:none;font-weight:600}h1{font-size:2.1rem;line-height:1.2;margin:.4em 0}
.formula{background:#eff6ff;border:1px solid #bfdbfe;border-radius:14px;padding:22px;text-align:center;font-size:1.5rem;font-weight:700;margin:22px 0;overflow-x:auto}
.calc{background:#f9fafb;border:1px solid #e5e7eb;border-radius:16px;padding:22px;margin:22px 0}
.calc label{display:block;font-weight:600;margin:12px 0 4px}.calc input,.calc textarea{width:100%;box-sizing:border-box;padding:12px 14px;font-size:1.05rem;border:1px solid #d1d5db;border-radius:10px}
.btn{display:inline-block;background:#2563eb;color:#fff;border:0;padding:13px 24px;border-radius:12px;font-weight:700;font-size:1rem;cursor:pointer;margin:16px 10px 0 0}
.btn.alt{background:#fff;color:#2563eb;border:2px solid #2563eb}
#out{margin-top:20px}.answer{background:#ecfdf5;border:2px solid #10b981;border-radius:14px;padding:20px;text-align:center;font-size:1.35rem;font-weight:800;margin:16px 0;overflow-x:auto}
.box{background:#f9fafb;border:1px solid #e5e7eb;border-radius:14px;padding:18px 22px;margin:18px 0}.tip{background:#fffbeb;border-color:#fde68a}
nav.related a{display:inline-block;margin:4px 8px 4px 0;color:#2563eb}footer{color:#6b7280;font-size:.9rem;margin-top:40px}
ul.calcs{columns:2;line-height:2}ul.calcs a{color:#2563eb}`;

function clientScript(slug, aiTemplate){
  const helpers = [fmt,gcd,evalExpr,erf,nums].map(f=>f.toString()).join('\n');
  const calcFn = CALC[slug].toString();
  return `<script>
${helpers}
var calcFn = ${calcFn};
var aiTemplate = ${JSON.stringify(aiTemplate)};
function vals(){ var v={}, els=document.querySelectorAll('[data-f]'); els.forEach(function(e){v[e.getAttribute('data-f')]=e.value;}); return v; }
function show(html){ document.getElementById('out').innerHTML=html; }
function escHtml(s){ return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
document.getElementById('go').addEventListener('click',function(){
  try{ var r=calcFn(vals());
    show(r.steps.map(function(s){return '<p>'+escHtml(s)+'</p>';}).join('')+'<div class="answer">'+escHtml(r.answer)+'</div>');
  }catch(e){ show('<p><strong>Check inputs:</strong> '+escHtml(e.message)+'</p>'); }
});
document.getElementById('ai').addEventListener('click',function(){
  var v=vals(), q=aiTemplate.replace(/\\{(\\w+)\\}/g,function(m,k){return v[k]||'';});
  show('<p>Solving step by step…</p>');
  fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:q,history:[]})})
   .then(function(r){return r.json();}).then(function(j){
     var s=j.structured||{};
     var clean=function(t){return escHtml(String(t||'').replace(/\\$\\$?/g,'').replace(/\\*\\*/g,''));};
     var html='';
     if(s.formula) html+='<div class="formula">'+clean(s.formula)+'</div>';
     html+=(s.steps||[]).map(function(t){return '<p>'+clean(t)+'</p>';}).join('');
     if(s.finalAnswer) html+='<div class="answer">'+clean(s.finalAnswer)+'</div>';
     show(html||'<p>'+clean(j.answer||j.error||'AI busy — try again in a minute.')+'</p>');
   }).catch(function(){ show('<p>AI busy — try again in a minute, or open the full solver.</p>'); });
});
<\/script>`;
}

function pageShell(title, desc, path, body){
  const url = SITE + '/' + path;
  const ld = JSON.stringify({"@context":"https://schema.org","@type":"WebApplication","name":title,"description":desc,"url":url,"applicationCategory":"EducationalApplication","operatingSystem":"Web","offers":{"@type":"Offer","price":"0","priceCurrency":"USD"},"publisher":{"@type":"Organization","name":"Mathxity","url":SITE}});
  const bc = JSON.stringify({"@context":"https://schema.org","@type":"BreadcrumbList","itemListElement":[{"@type":"ListItem","position":1,"name":"Home","item":SITE+"/"},{"@type":"ListItem","position":2,"name":"Calculators","item":SITE+"/calculators/"},{"@type":"ListItem","position":3,"name":title,"item":url}]});
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} — Free Step-by-Step | Mathxity</title><meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${url}"><meta property="og:title" content="${esc(title)} | Mathxity">
<meta property="og:description" content="${esc(desc)}"><meta property="og:type" content="website"><meta property="og:url" content="${url}">
<script type="application/ld+json">${ld}</script><script type="application/ld+json">${bc}</script>
<style>${CSS}</style></head><body>
<header><a href="/">Mathxity — AI Math Solver</a><a href="/calculators/">Calculators</a><a href="/topics/">Topics</a><a href="/sat/">SAT Math</a><a href="/formulas/">Formulas</a></header>
<main class="wrap">${body}
<footer>Mathxity — free step-by-step math solver. Type or snap a photo of any problem at <a href="/">mathxity.com</a>.</footer>
</main></body></html>`;
}

function renderCalc(p){
  const [slug,title,formula,intro,fields,exQ,exA,tip,ai,topic] = p;
  const desc = title + ': ' + intro + ' Free, instant, with step-by-step working.';
  const inputs = fields.map(f=>{
    const long = f[0]==='problem'||f[0]==='data'||f[0]==='points';
    const input = long
      ? `<textarea data-f="${f[0]}" rows="3">${esc(f[2])}</textarea>`
      : `<input data-f="${f[0]}" value="${esc(f[2])}">`;
    return `<label>${esc(f[1])}</label>${input}`;
  }).join('');
  const related = PAGES.filter(x=>x[0]!==slug).slice(0,10)
    .map(x=>`<a href="/${x[0]}/">${esc(x[1])}</a>`).join('');
  const body = `<p><a href="/">Home</a> › <a href="/calculators/">Calculators</a> › ${esc(title)}</p>
<h1>${esc(title)}</h1><p>${esc(intro)}</p>
<div class="formula">${esc(formula)}</div>
<div class="calc"><h2>Calculate</h2>${inputs}
<button class="btn" id="go">Calculate</button><button class="btn alt" id="ai">AI step-by-step</button>
<div id="out"></div></div>
<h2>Worked example</h2><div class="box"><p><strong>Question:</strong> ${esc(exQ)}</p><p><strong>Solution:</strong> ${esc(exA)}</p></div>
<div class="box tip"><strong>Remember:</strong> ${esc(tip)}</div>
<h2>How to use</h2><p>Enter your values above and tap Calculate for an instant answer with working. Tap AI step-by-step for a full Given → Step 1, Step 2 → boxed final answer explanation, or open the <a href="/">Mathxity solver</a> to type or snap a photo of any problem. Learn the topic first: <a href="${topic}">${esc(title)} guide</a>.</p>
<h2>More free calculators</h2><nav class="related">${related}<a href="/calculators/">All calculators</a></nav>
${clientScript(slug, ai)}`;
  return pageShell(title, desc, slug + '/', body);
}

function renderHub(){
  const lis = PAGES.map(p=>`<li><a href="/${p[0]}/">${esc(p[1])}</a></li>`).join('');
  const body = `<p><a href="/">Home</a> › Calculators</p>
<h1>Free Math Calculators</h1><p>20 free calculators with instant answers and AI step-by-step working: calculus, algebra, statistics, geometry, SAT and chemistry.</p>
<ul class="calcs">${lis}</ul>
<p>Need a full solution? Open the <a href="/">Mathxity AI solver</a> — type or snap a photo of any problem.</p>`;
  return pageShell('Free Math Calculators','20 free math calculators with step-by-step working: integral, derivative, quadratic, fraction, limit, matrix, z-score and more.','calculators/',body);
}

module.exports = (req, res) => {
  const slug = String(req.query.slug || '').replace(/\/$/,'');
  res.setHeader('Content-Type','text/html; charset=utf-8');
  if (slug === 'calculators') {
    res.statusCode = 200;
    res.setHeader('Cache-Control','public, s-maxage=86400, stale-while-revalidate=604800');
    return res.end(renderHub());
  }
  const p = PAGES.find(x=>x[0]===slug);
  if (!p) {
    res.statusCode = 404;
    return res.end('<!doctype html><title>Not found | Mathxity</title><h1>Page not found</h1><p><a href="/calculators/">All calculators</a></p>');
  }
  res.statusCode = 200;
  res.setHeader('Cache-Control','public, s-maxage=86400, stale-while-revalidate=604800');
  res.end(renderCalc(p));
};
module.exports._pages = PAGES;
module.exports._calc = CALC;
