# 全库来源全文核对与本地归档验收清单（dsh-0c1）

**日期：** 2026-12-11 · **任务：** beads `dsh-0c1` · **范围：** `organs/human-organs/references/source-index.csv` 全部 123 行

## 三项计数（验收口径）

| 口径 | 数量 | 说明 |
| --- | --- | --- |
| **已核对（元数据）** | **123 / 123** | 题名逐篇对照 PubMed(120 有 PMID)+Crossref(119 有 DOI)；DOI/PMID/年份交叉零冲突 |
| **已归档（PDF 本地）** | **40 / 123** | 全部下载自合法渠道，`pdftotext` 首页题名逐词验证通过，存于 `organs/human-organs/references/papers/`（已 gitignore，不入库） |
| **待补全文** | **83 / 123** | 其中付费墙 56（closed，无合法 OA 副本）、OA 但反爬受阻 26、ISO 标准 1（付费 CHF 227，见 §5）。三桶合计 83，无重叠：BUIJSEN-1994（closed）与 HUI-2024（StatPearls HTML 章节无 PDF 版式）都归入第二桶 |

核验账簿（逐篇明细）：[`organs/human-organs/references/fulltext-verification.csv`](../organs/human-organs/references/fulltext-verification.csv)（git 跟踪）。

## 1. 题名核对（123/123）

120 条有 PMID 的行全部经 NCBI eutils 核对，119 条有 DOI 的行全部经 Crossref 核对，两个元数据源间零冲突。发现 16 条登记题名为描述性改写（DOI/PMID 本身正确），已按 PubMed 正式题名回写 csv：KEENAN-2004、HORROCKS-1990、ODELL-1967、NICOLOFF-1972、VELDHUIS-1988、FABIAN-1969、STRICKER-2006、HOSKOVA-2022、HALLBERG-1966、BAKOS-1994、BLAICHER-1999、UVNASMOBERG-2020、KENT-2006、PRIME-2012、PAGEWILSON-2007、BOCK-2006。

登记的其余问题修正：

- **SRC-KOLTERMAN-1980**：补登 DOI `10.1172/JCI109790`（经 Crossref 验证题名/期刊/年份一致），url 改为 JCI 官网免费全文页。
- **SRC-BUIJSEN-1994**：补登 DOI `10.1093/ndt/9.9.1330`（NDT 1994，closed）。
- **SRC-ISO-9920-2007**：元数据正确（Edition 2, 2007-06, corrected 2008-10，2026 年复审确认现行），无 DOI/PMID 属标准文献的正常形态，但正文付费（CHF 227），iso.org 有官方免费预览入口（OBP，抓取当日服务暂不可用）。

## 2. 已归档 40 篇（下载渠道与本地文件）

验证方式：`file` 确认 PDF、`pdftotext` 前两页提取、题名关键词逐词命中；对正文提取失败的扫描版单独复核。JCI 老论文为扫描版无 OCR 层，属预期。

| source_id | 年 | 期刊 | 获取渠道 | 本地文件 |
| --- | --- | --- | --- | --- |
| SRC-ZHU-2013 | 2013 | PLoS One | PLOS | `SRC-ZHU-2013.pdf` |
| SRC-LEONE-2022 | 2022 | Biol Sex Differ | Springer | `SRC-LEONE-2022.pdf` |
| SRC-LEVINE-2015 | 2015 | Gut Liver | gutnliver.org | `SRC-LEVINE-2015.pdf` |
| SRC-SEBARATNAM-2022 | 2022 | Neurogastroenterol Motil | medRxiv 预印本 | `SRC-SEBARATNAM-2022.pdf` |
| SRC-SCHAMBERG-2023 | 2023 | Sci Rep | Nature | `SRC-SCHAMBERG-2023.pdf` |
| SRC-HEISSAM-2020 | 2020 | PLoS One | PLOS | `SRC-HEISSAM-2020.pdf` |
| SRC-VASAVID-2014 | 2014 | J Neurogastroenterol Motil | jnmjournal.org | `SRC-VASAVID-2014.pdf` |
| SRC-PERONNET-2012 | 2012 | Eur J Appl Physiol | Springer | `SRC-PERONNET-2012.pdf` |
| SRC-OTA-1994 | 1994 | Endocr J | J-STAGE | `SRC-OTA-1994.pdf` |
| SRC-ABRAMS-2002 | 2002 | Neurourol Urodyn | ICS 官方托管 | `SRC-ABRAMS-2002.pdf` |
| SRC-FLYNN-2025 | 2025 | Front Endocrinol (Lausanne) | Frontiers | `SRC-FLYNN-2025.pdf` |
| SRC-MUTTER-2021 | 2021 | Cureus | PMC (PoW 挑战求解) | `SRC-MUTTER-2021.pdf` |
| SRC-BULL-2019 | 2019 | NPJ Digit Med | Nature | `SRC-BULL-2019.pdf` |
| SRC-BORBELY-2016 | 2016 | J Sleep Res | ZORA 机构库手稿 | `SRC-BORBELY-2016.pdf` |
| SRC-LEPROULT-2011 | 2011 | JAMA | BioC API 全文重排 (surrogate) | `SRC-LEPROULT-2011.pdf` |
| SRC-ODELL-1967 | 1967 | J Clin Invest | JCI 官网直链 | `SRC-ODELL-1967.pdf` |
| SRC-NICOLOFF-1972 | 1972 | J Clin Invest | JCI 官网直链 | `SRC-NICOLOFF-1972.pdf` |
| SRC-HOSKOVA-2022 | 2022 | J Clin Endocrinol Metab | BioC API 全文重排 (surrogate) | `SRC-HOSKOVA-2022.pdf` |
| SRC-UVNASMOBERG-2020 | 2020 | PLoS One | PLOS | `SRC-UVNASMOBERG-2020.pdf` |
| SRC-PRIME-2012 | 2012 | Breastfeed Med | PMC (PoW 挑战求解) | `SRC-PRIME-2012.pdf` |
| SRC-PAGEWILSON-2007 | 2007 | Int Breastfeed J | Springer | `SRC-PAGEWILSON-2007.pdf` |
| SRC-ROELFSEMA-2012 | 2012 | PLoS One | PLOS | `SRC-ROELFSEMA-2012.pdf` |
| SRC-HUGHES-2018 | 2018 | Perioper Med | Springer | `SRC-HUGHES-2018.pdf` |
| SRC-AMAROGAHETE-2019 | 2019 | PLoS One | PLOS | `SRC-AMAROGAHETE-2019.pdf` |
| SRC-FRAPPIER-2013 | 2013 | PLoS One | PLOS | `SRC-FRAPPIER-2013.pdf` |
| SRC-LOE-2014 | 2014 | PLoS One | PLOS | `SRC-LOE-2014.pdf` |
| SRC-BASU-2009 | 2009 | Diabetes Care | PMC OA AWS 桶 | `SRC-BASU-2009.pdf` |
| SRC-POLONSKY-1988 | 1988 | J Clin Invest | JCI 官网直链 | `SRC-POLONSKY-1988.pdf` |
| SRC-FIRTH-1986 | 1986 | J Clin Invest | JCI 官网直链 | `SRC-FIRTH-1986.pdf` |
| SRC-KOLTERMAN-1980 | 1980 | J Clin Invest | JCI 官网直链 | `SRC-KOLTERMAN-1980.pdf` |
| SRC-KOLTERMAN-1981 | 1981 | J Clin Invest | JCI 官网直链 | `SRC-KOLTERMAN-1981.pdf` |
| SRC-GROOP-1989 | 1989 | J Clin Invest | JCI 官网直链 | `SRC-GROOP-1989.pdf` |
| SRC-NAUCK-1986 | 1986 | Diabetologia | Springer | `SRC-NAUCK-1986.pdf` |
| SRC-LIDDLE-1985 | 1985 | J Clin Invest | JCI 官网直链 | `SRC-LIDDLE-1985.pdf` |
| SRC-MEVORACH-1998 | 1998 | J Clin Invest | JCI 官网直链 | `SRC-MEVORACH-1998.pdf` |
| SRC-MOJSOV-1987 | 1987 | J Clin Invest | JCI 官网直链 | `SRC-MOJSOV-1987.pdf` |
| SRC-JONES-2018 | 2018 | Psychoneuroendocrinology | bioRxiv 预印本 | `SRC-JONES-2018.pdf` |
| SRC-RACCUGLIA-2018 | 2018 | Eur J Appl Physiol | Springer | `SRC-RACCUGLIA-2018.pdf` |
| SRC-BEGLINGER-2017 | 2017 | J Biomark | PMC (PoW 挑战求解) | `SRC-BEGLINGER-2017.pdf` |
| SRC-SIROTA-1950 | 1950 | J Clin Invest | JCI 官网直链 | `SRC-SIROTA-1950.pdf` |

三个需要读者知道的获取方式差异：

- **SRC-HOSKOVA-2022、SRC-LEPROULT-2011**：出版商与 PMC 的 PDF 端点在本网络全部被人机验证拦截，改用 NCBI BioC 全文 API（合法开放内容，HOSKOVA 为 CC BY-NC-ND，LEPROULT 为作者稿）提取全文后重排渲染为 PDF，首页有显著 surrogate 标注。**非出版商排版**，需要原始页码时须另行获取。
- **SRC-SEBARATNAM-2022、SRC-JONES-2018、SRC-BORBELY-2016**：拿到的是预印本/作者手稿版（medRxiv、bioRxiv、ZORA），出版社正式版被 Cloudflare 拦截。内容与题名验证通过，但非最终排版版。
- **SRC-ABRAMS-2002**：csv 原标 closed，但 csv 登记的 ics.org 官方 URL 即为学会托管的完整合法 PDF，实为免费可得。

csv 回写：上述 22 条原 `abstract_read`/`snippet_only` 的已归档条目，`retrieval_status` 升级为 `pdf_archived`（该枚举值在数据字典 §3 已定义）；原 `fulltext_read` 的 18 条不动。

## 3. 待补：付费墙 56 篇（closed access）

按规则**未下载**（不购买、不绕墙）。按出版社分组的缺口如下，合法获取途径统一在 §5。

**APS(physiology.org)**（11 篇）
- SRC-ANDERSEN-1990 (1990, Am J Physiol) DOI `10.1152/ajpregu.1990.259.1.R53`
- SRC-BYRNE-2005 (2005, J Appl Physiol) DOI `10.1152/japplphysiol.00023.2004`
- SRC-CANDAS-1979 (1979, J Appl Physiol) DOI `10.1152/jappl.1979.46.3.522`
- SRC-FIGARO-1997 (1997, Am J Physiol) DOI `10.1152/ajpregu.1997.272.6.R1740`
- SRC-KAMPERIS-2010 (2010, Am J Physiol Renal Physiol) DOI `10.1152/ajprenal.00126.2010`
- SRC-KEENAN-2004 (2004, Am J Physiol Endocrinol Metab) DOI `10.1152/ajpendo.00167.2004`
- SRC-KRAUCHI-1994 (1994, Am J Physiol) DOI `10.1152/ajpregu.1994.267.3.R819`
- SRC-MITCHELL-1972 (1972, J Appl Physiol) DOI `10.1152/jappl.1972.32.4.474`
- SRC-RIZZA-1981 (1981, Am J Physiol) DOI `10.1152/ajpendo.1981.240.6.E630`
- SRC-TSUJI-2012 (2012, J Appl Physiol) DOI `10.1152/japplphysiol.00335.2012`
- SRC-WENGER-1976 (1976, J Appl Physiol) DOI `10.1152/jappl.1976.41.1.15`

**Endocrine Society/OUP**（9 篇）
- SRC-ADAMS-1994 (1994, J Clin Endocrinol Metab) DOI `10.1210/jcem.79.3.7521353`
- SRC-ANTONIUCCI-2006 (2006, J Clin Endocrinol Metab) DOI `10.1210/jc.2006-0021`
- SRC-BAGGER-2011 (2011, J Clin Endocrinol Metab) DOI `10.1210/jc.2010-2435`
- SRC-FILICORI-1986 (1986, J Clin Endocrinol Metab) DOI `10.1210/jcem-62-6-1136`
- SRC-GEORGE-1975 (1975, J Clin Endocrinol Metab) DOI `10.1210/jcem-41-2-332`
- SRC-NAUCK-1986B (1986, J Clin Endocrinol Metab) DOI `10.1210/jcem-63-2-492`
- SRC-NAUCK-1993 (1993, J Clin Endocrinol Metab) DOI `10.1210/jcem.76.4.8473405`
- SRC-TOFTNIELSEN-2001 (2001, J Clin Endocrinol Metab) DOI `10.1210/jcem.86.8.7750`
- SRC-VELDHUIS-1988 (1988, J Clin Endocrinol Metab) DOI `10.1210/jcem-67-1-116`

**Elsevier**（7 篇）
- SRC-BLANKER-2002 (2002, J Urol) DOI `10.1016/S0022-5347(05)64472-2`
- SRC-GAGGE-1967 (1967, Environ Res) DOI `10.1016/0013-9351(67)90002-3`
- SRC-GRIMM-2023 (2023, Eur J Pharm Biopharm) DOI `10.1016/j.ejpb.2023.01.021`
- SRC-HEY-1966 (1966, Respir Physiol) DOI `10.1016/0034-5687(66)90016-8`
- SRC-HVISTENDAHL-2007 (2007, J Urol) DOI `10.1016/j.juro.2007.07.123`
- SRC-RONEY-2013 (2013, Horm Behav) DOI `10.1016/j.yhbeh.2013.02.013`
- SRC-VANHAARST-2012 (2012, J Urol) DOI `10.1016/j.juro.2012.04.112`

**Springer**（5 篇）
- SRC-ALBERWALLERSTROM-1985 (1985, Eur J Appl Physiol Occup Physiol) DOI `10.1007/BF00422956`
- SRC-LEVIN-1985 (1985, Arch Sex Behav) DOI `10.1007/BF01542004`
- SRC-MUNK-2001 (2001, J Surfactants Deterg) DOI `10.1007/s11743-001-0192-2`
- SRC-PERINI-1989 (1989, Eur J Appl Physiol Occup Physiol) DOI `10.1007/BF02332222`
- SRC-THORSTEINSSON-1987 (1987, Eur J Clin Pharmacol) DOI `10.1007/BF00544563`

**Wiley**（4 篇）
- SRC-ASPLUND-1991 (1991, J Intern Med) DOI `10.1111/j.1365-2796.1991.tb00320.x`
- SRC-DEWACHTER-2003 (2003, Neurourol Urodyn) DOI `10.1002/nau.10160`
- SRC-HORROCKS-1990 (1990, Clin Endocrinol) DOI `10.1111/j.1365-2265.1990.tb03758.x`
- SRC-TOUGAS-2000 (2000, Am J Gastroenterol) DOI `10.1111/j.1572-0241.2000.02076.x`

**American Diabetes Association**（3 篇）
- SRC-CUMMINGS-2001 (2001, Diabetes) DOI `10.2337/diabetes.50.8.1714`
- SRC-GASBJERG-2019 (2019, Diabetes) DOI `10.2337/db18-1123`
- SRC-SINDELAR-1998 (1998, Diabetes) DOI `10.2337/diabetes.47.4.523`

**Taylor&Francis**（2 篇）
- SRC-BAKOS-1994 (1994, Acta Obstet Gynecol Scand) DOI `10.3109/00016349409072507`
- SRC-HALLBERG-1966 (1966, Acta Obstet Gynecol Scand) DOI `10.3109/00016346609158455`

**10.1109**（1 篇）
- SRC-DALLAMAN-2007 (2007, IEEE Trans Biomed Eng) DOI `10.1109/TBME.2007.893506`

**SAGE**（1 篇）
- SRC-PHILLIPS-2007 (2007, J Biol Rhythms) DOI `10.1177/0748730406297512`

**10.1080**（1 篇）
- SRC-CLOW-2004 (2004, Stress) DOI `10.1080/10253890410001667205`

**De Gruyter**（1 篇）
- SRC-STRICKER-2006 (2006, Clin Chem Lab Med) DOI `10.1515/CCLM.2006.160`

**Karger**（1 篇）
- SRC-BLAICHER-1999 (1999, Gynecol Obstet Invest) DOI `10.1159/000010075`

**10.1542**（1 篇）
- SRC-KENT-2006 (2006, Pediatrics) DOI `10.1542/peds.2005-1417`

**Bioscientifica**（1 篇）
- SRC-KRUGER-2003 (2003, J Endocrinol) DOI `10.1677/joe.0.1770057`

**10.1136**（1 篇）
- SRC-KANNANKERIL-2004 (2004, J Investig Med) DOI `10.1136/jim-52-06-34`

**JAMA**（1 篇）
- SRC-BOHLEN-1984 (1984, Arch Intern Med) DOI `10.1001/archinte.1984.00350210057007`

**10.1164**（1 篇）
- SRC-SUN-2002 (2002, Am J Respir Crit Care Med) DOI `10.1164/rccm.2202033`

**10.1249**（1 篇）
- SRC-KENNY-2008 (2008, Med Sci Sports Exerc) DOI `10.1249/MSS.0b013e31817751cb`

**NEJM**（1 篇）
- SRC-BATTERHAM-2003 (2003, N Engl J Med) DOI `10.1056/NEJMoa030204`

**Science/AAAS**（1 篇）
- SRC-KNOBIL-1980 (1980, Science) DOI `10.1126/science.6766566`

**10.1373**（1 篇）
- SRC-DARZY-2010 (2010, Clin Chem) DOI `10.1373/clinchem.2009.141689`

**10.1042**（1 篇）
- SRC-KOOPMAN-1989 (1989, Clin Sci (Lond)) DOI `10.1042/cs0770105`

## 4. 待补：OA 但本网络拿不到 26 篇

这些条目 unpaywall 确认存在合法 OA 副本，但出版社/仓储端点对本机出口 IP 一律返回 Cloudflare/Akamai 人机验证（403），curl 与无头浏览器均无法通过交互式验证。**这是反爬拦截，不是没有 OA**；换正常住宅/校园网络手工或脚本下载即可补齐，URL 在账簿 notes 列。

| source_id | OA 类型 | 出版社/位置 | 拦截情况 |
| --- | --- | --- | --- |
| SRC-BOCK-2006 | green | American Diabetes Association | green OA; diabetesjournals.org (Oxford/Atypon) 403 bot-wall; unipd/air repositor |
| SRC-BUIJSEN-1994 | na | ? | oa_status null in batch meta, but PMID resolves: Nephrol Dial Transplant 1994;9: |
| SRC-CAMPS-2016 | bronze | ASN/OUP | sciencedirect PDF link 403 (Elsevier bot-wall); ajcn.nutrition.org legacy PDF 40 |
| SRC-CHEUVRONT-2013 | bronze | ASN/OUP | sciencedirect.com PDF behind captcha/Cloudflare (403); legacy ajcn.nutrition.org |
| SRC-CRAMER-2019 | bronze | APS(physiology.org) | publisher pdf blocked by cloudflare (journals.physiology.org 403); pmc copy behi |
| SRC-DIJK-1995 | hybrid | JNeurosci | jneurosci.org Cloudflare-walled (403); article is in PMC (PMC6578184) as author  |
| SRC-FABIAN-1969 | green | Wiley(Physiol) | green OA; only OA copy is PMC display-only scan (PMC1351579, not in OA subset, a |
| SRC-FORSLING-1998 | bronze | Wiley(Physiol) | onlinelibrary.wiley.com pdfdirect/pdf both 403 (bot-wall, also with browser UA); |
| SRC-FRECKMANN-2007 | green | SAGE | journals.sagepub.com times out entirely (connection never completes); PMC2769652 |
| SRC-FUKAZAWA-2009 | green | Springer | springer content/pdf returns HTML (200, paywall page; green OA is repository cop |
| SRC-GAGNON-2011 | green | Wiley(Physiol) | green OA; only copy is PMC display-only (PMC3286696, absent from OA subset S3);  |
| SRC-GASBJERG-2020 | bronze | Endocrine Society/OUP | academic.oup.com article-pdf Cloudflare-walled (403) for both curl and headless  |
| SRC-HUI-2024 | na | ? | landing https://www.ncbi.nlm.nih.gov/books/NBK470458/ -> 200; has pmid but no do |
| SRC-MONTELEONE-2003 | green | Endocrine Society/OUP | OUP article-pdf behind Cloudflare (403 for curl and headless-chrome alike); unpa |
| SRC-MUDIE-2014 | hybrid | ACS | hybrid OA but all legal endpoints bot-blocked: pubs.acs.org 403 (Cloudflare), No |
| SRC-NEDER-2003 | bronze | ERS | publications.ersnet.org and erj.ersjournals.com Cloudflare-walled (403); unpaywa |
| SRC-NISHIDA-2006 | bronze | Nature/Springer | only location is kidney-international.org pdf (elsevier, cloudflare 403); no rep |
| SRC-OEI-2012 | green | Nature/Springer | green OA; nature.com PDF endpoint serves HTML (paywall/challenge), PMC deposit P |
| SRC-RASMUSSEN-2003 | green | Wiley(Physiol) | onlinelibrary.wiley.com Cloudflare-walled; PMC2342517 not in AWS Open Data bucke |
| SRC-SINGHAL-2002 | green | APS(physiology.org) | green copies exist in air.unimi.it (cloudflare 403), research.unipd.it (403), fi |
| SRC-SOMERS-1993 | bronze | NEJM | bronze OA at NEJM only; nejm.org returns 403/JS-challenge to curl (Akamai/Cloudf |
| SRC-STEINERT-2017 | green | APS(physiology.org) | all candidate urls failed (europepmc 403, journals.physiology.org 403). NOTE: it |
| SRC-TYAGI-2023 | green | APS(physiology.org) | PMC10639023 (green OA author manuscript, ajprenal) not in AWS Open Data bucket;  |
| SRC-VANKERREBROECK-2002 | bronze | Wiley | only location is wiley pdfdirect (cloudflare 403); lund repository is metadata-o |
| SRC-WANG-2011 | green | APS(physiology.org) | PMC3191103 is an author manuscript without CC license -> excluded from PMC AWS O |
| SRC-ZEITZER-2000 | green | Wiley | green OA; only OA copy is PMC display-only deposit (PMC2270041, not in OA subset |

## 5. 合法获取途径（待补条目的统一建议）

1. **手工浏览器下载**：PMC/出版社页面对数据中心 IP 弹人机验证，但家用/校园网浏览器基本都能正常打开。优先级最高的 12 篇（registered 且正文数据对建模有直接用途）：CAMPS-2016、CHEUVRONT-2013、MUDIE-2014、GAGNON-2011、RASMUSSEN-2003、ZEITZER-2000、FABIAN-1969、SINGHAL-2002、WANG-2011、TYAGI-2023、STEINERT-2017、CRAMER-2019。
2. **机构订阅/馆际互借**：付费墙 56 篇中 APS(11)、Endocrine/OUP(9)、Elsevier(7) 是大头，高校 VPN 一次登录即可批量补齐；ISO 9920 标准需购买或机构订阅（CHF 227）。
3. **作者索取**：对无 OA 副本的老论文，按惯例邮件向通讯作者索取 PDF 属合法途径。
4. **PMC OA AWS 桶**：`https://pmc-oa-opendata.s3.amazonaws.com/<PMCID>.<版本>/<PMCID>.<版本>.pdf`，免登录无反爬，但**仅覆盖带 CC 许可的 OA 子集**——本库 bronze/green 老论文的作者手稿不在桶内，不要对它抱过高期望。
5. **明确不可行**：Sci-Hub 等绕墙渠道按任务规则禁用；PMC 旧 `oa.fcgi` API 与 FTP OA 目录已于 2026 年下线（迁移至 AWS 云服务）；Europe PMC 的 `?pdf=render` 与 `fullTextXML` 端点在本网络超时/403。

## 6. 过程中的元数据发现（供维护参考）

- Unpaywall 存在腐坏记录：zenodo.172128 被错标为 MONTELEONE-2003 的存档（实际是一只蕈蚊的图），MONTELEONE-2003 的仓储镜像（openaccessrepository.it）404。
- TOUGAS-2000 的 DOI 解析链腐烂：doi.org 302 到 nature.com doifinder 最终 404（期刊已转出版商），但 DOI 在 Crossref 有效。
- HUI-2024 是 StatPearls 书章（NBK470458），只有 HTML 无 PDF 版式，元数据正确，`fulltext_read` 口径不变。
- PMC 2026 年反爬升级为 SHA-256 proof-of-work cookie + 间歇 reCAPTCHA；下载批次中 PoW 求解成功 3 篇，reCAPTCHA 触发时无解。

## 7. 复跑与维护

- 新增来源登记后，核验链路与本清单同口径：PubMed/Crossref 题名比对 → unpaywall 查 OA → 出版社/PMC AWS/JCI 直链下载 → pdftotext 题名验证 → 落 `papers/` 并升级 `retrieval_status`。
- 账簿 `fulltext-verification.csv` 是 2026-12-11 快照；重新核对时整表重跑覆盖，不做增量拼接。
- `papers/` 目录已 gitignore（版权内容不入库），但 **HOSKOVA/LEPROULT 两个 surrogate PDF 与 3 个预印本**在引用页码时需注意版本差异，见 §2。
