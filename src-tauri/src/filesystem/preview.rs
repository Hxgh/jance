use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

use serde::Serialize;

const FULL_READ_LIMIT: u64 = 1024 * 1024;
const PAGE_READ_LIMIT: u64 = 256 * 1024;
const LONG_LINE_LIMIT: usize = 16 * 1024;

// Same high-frequency Hanzi / Hangul sets as packages/shared/src/legacyTextEncoding.ts
// so GB18030 and EUC-KR/CP949 disambiguation matches upstream T3 Code behavior.
const COMMON_HANZI: &str = "丁七三不丑且丘丛东丢两个丰串临丹丽举乃久么乎乏乐乔乘九买乱乳乾了二亏互井交产京亮亲人仁仅仆仇今介仍从仓付代令们件价任份仿企伏伐伙会传伦伯估伴但低何佛你佩佳例供侧侯侵便促俄俊俘保俩俱倍倒候借倾假偏健偶偿傅储催傲儒儿充光克免党入全八公六兰共关兵其具典兼内冈册冒军农冠冬冯冰冲决况冷冻净凉凌减凝几凡凤凭凯出击函刀分切刊划列刘刚创初判利别到券刺刻剂前剑剥剧剪副割力劝办功加劣动努劫励劲劳勃勉勒勤勾包匆化北匙匠匹区千半华卑单卖南博卜卡卢即却卵卷卿厂历厉厚去参叉及反发取变叛叠口古句另叫可号吃各合吉吊名后吕吗君否吧吨含启吵吹呆呈告呢呵呼命和咐咳哀品哈哥哦哩哪哭哼唇唉唤唱啊啦喉喊喘喝喷嘉嘛器囊回困固国圈地场均坏块坚坡垂埃埋城培基堆堡堪塞境墓墙墨壁壳处备复多够大夫夸夹夺奇奈奉奋契奔奖奥女奴奶奸好如妇妈妙妨妮妹妻姆姐姑娘娜婆婚媒嫁孔存孟季孤孩宁安宏官定宝客宫害家容宽宾寂寄密富寒察寸对导封将尔尖尘尝就尺尼尽尿局层居屈届屏履岂岗岛岸峰崇崩嵌川工巧巨差己巴币布帕帝带帮常帽幅幕干平年并幻广庆床库底店庙府庞废度康廉廊建开弃弄弗弟弥弱弹强归当录彩彭彻彼径待很律得德必忌忍忙快念忽怀怒怕怖怜急怪恋恐恒恢恨恩恭恰恶恼悄悔患您悲情惊惑惠惧惨惩惯愁感愤慈慌慕慢慧懂懒戈成戒或截戴户房扁才扑打扔扣扩扭扮扯扰扶批承技把抖抗抚抛抢护报披抱抵抹抽担拆拉拍拒拔拘拜拟拦拨括拳拼拿持挂按挡挤挥挨捏捕换据捷掉排掠接控措描插揭搞搬搭摆摩摸撒撤播操擎擦改攻放故敌敏救教敢敦敬敲斑斗料斤斥断方旁旅旗既日旦旧昂昆昌明昏春晃晋晨普景晴晶暖暗暴曲更曹曼朋服朗朝期木末本朴朵机权杆李材村杜杠来杯杰板极构林枚果枪架柏某染柔柜柠查柯柳柴标栏核根格桂框案档桥梁梅梦检棉棋棵楚楼概模横橙欠次欢欧欺款歉歌此步歧歼残段殿毁母每毒比毕毛毫民气氛求汇汉汗江池汽沉沟没河泉泊法泛泡波泥泪洁洛洞津洪活派流浅测济浑浓浩浪浮海润涵淡混清渐渠渡港渴湖溃溜滑滚满滤滴漂漏漠漫潘潜潮澳激灌火灭灯灰灵炉炮点炼烂烈烦热焦然煤燃爆爬爱爵父爸爹片版牌牛牢牧牵犯狂狐狗狠独狸狼猎猛猜猫率玛玫环玲玻班球理琴瑞璃瓜瓶甘甲电男画畅界留略番疆疗疯疲疾病痕癌登白百的皆皇皮盆监盒盖盗盘盟目盯盲盾眉看眠睛督瞧瞪矛短矮矿码破础确碍碰磁磨礼票祭祸禁福离秋科秒秘秦积称程稿穆究穷空穿窃窗立竞竟竭端笔符第笼等答策筹签简管箭篇篷簿籍米类粉粒粗粮粹精糊紧累繁纠红级纪纯纲纳纷纽练经绑结绕绘给络绝继绩绿缓编缝缠缴缺罗罚罢美群翅翠翰翻老考而耐耕耗耳聊联聚聪肉肌肚肝肠股肤肥肩肯肺胆背胖胞胡胶能脆脉脊脑脚脸腊腐腔腹膀膜臂臣臭航般舰舱船良艰艾节芬花芳苍苗若苦范茨茫茶草荐荒荡荣荷莉莫莱莲获菌菜菲萨落葛葡董蒂蒋蒙蓝蔽薄藏虎虑虫蛋蛮蜂蜜融街衡补表衬袋被裁裂裤裹覆见观规览觉角解触警计订认让记讲论访评词诚话诞该请诺读课调谅谋谨谱谷豆豪貌贝负贡财败货贫购贯贵贷贸费贺贾赋赌赐赔赖赛赤赫赴赶起趁超趋趣跌跑距跟跨跪路践踩躲车轨轮软轰轻较辅辆辈辉辑辞辨辩辱边辽达迁过迈近返还进连迟迪迫迷迹逆递逗逻逼遍道遣避邓那邦邻郎部郭都配酒酬酷采里量金鉴钢钩钮钱铃铭铰铺链锅锋锐错锚锦键锯镜长门闭闯间闷闹阁阔队防阶阿附际陆陈降除陪陵隆隔隶难集雇雕零雷霍露霸青静靛非靠面革韩顶顾顿颁领颇颈频颗额颤风飘飞餐饭饱饿馆馈马驰驱驳驾骂骑骗骨高鬼魂魔鲁鲍鸟鸡鸣鸿鹏鹿麦麻黄黎黑默鼓鼻齐齿龄龙";
const COMMON_HANGUL: &str = "가각간갈감갑값강갖같개객갱거건걷걸검것게겠겨격겪견결겼경곁계고곧골곳공과관괄광괜교구국군굴굵권귀규균그극근글금급기긴길김깁깅깊까깔깜깨꺼껐께꼭꼴꾸꿀꿈뀌뀐뀔뀝끄끊끌끔끝나낙난날남납났낭낮내낸낼냄냅냈너널넓넘넣네넥넷녁년념녕노녹논놀농높놓뇌누눈눌뉴느는늘능니닌님닙닝다단닫달담답당닿대댓더덕던덜덮데덴델도독돈돌돕동되된될됨됩두둘둡뒤듈드득든듣들듦듬듭듯등디딧딩따딸땅때떠떤떻또똑뛰뛴뛸뜀뜁뜨뜻띄라락란랄람랍랑래랙랜램랩랫략량러런럴럼럽렇레렉렌렛려력련렬렴렵렸령례로록론롤롬롭롱뢰료룡루룬룰룹류률륨르른를름릅리릭린릴림립릿링마막만많말맛망맞맡매맨맹머먹먼멀멈멋메멘며면명몇모목몰몸못묘무묶문묻물뭇뮤뮬므미민밀밋밍및밑바박밖반받발밝밤밥방배백버번벌범법벗베벤벨벽변별병보복본볼봄봅봇봉부북분불붙뷰브블비빈빌빛빠빨빼뺀뺍뻐뽑뿐쁘사삭산살삼상새색샌샘생샷섀서석선설섬섯성세섹센셀셈셋셔션셨셸소속손솔솟송쇠쇼수숙순술숨숫쉬쉼쉽슈스슨슬습승시식신실싫심싱싶싸싹쌍쌓써썼쓰쓴쓸씁씨씩씬아악안앉않알암압았앙앞애액앨앱야약얇양어억언얻얼엄업없엇었에엔엘여역연열엶엽였영옆예오옥온올옮옴옵와완왔왕왜외왼요욕용우운울움웃워원월웠웨웹위유육윤율융으은을음응의이익인일읽잃임입있잊자작잔잘잠잡장재저적전절점접정제젝젠져졌조족존좁종좋좌죄주죽준줄줌줍중줘쥐즈즉즐즘증지직진질짐집징짚짜짝짧째쪼쪽찍차착찬찮찰참찼창찾채책챌챙처척천철첨첩첫청체쳇쳐초촉촌총최추축출춤춥충춰췄췌취츠측층치칙친칠침칩칭카칵캐캔캘캡커컨컬컴케켓켜켠켤켬켰코콘콜쿄쿠쿼퀘퀴큐크큰클큼큽키킬킵킹타탁탄탈탐탑태택탬탭터턴털테텍텐템토톡톤톱통퇴투툴튀튜트특튼틀티틱틸팀팁팅파판팔팝패팩팬퍼페펴편펼평포폭폰폴폼표푸푼풀품풍퓨프픈플피픽핀필핑하학한할함합핫항해핵핸햇했행향허헌험헤혀혁현혈협혔형혜호혼홀홈홍화확환활황회획횟효후훅훈훌훨휘휴흐흑흔흘흡흥희흰히힌힐힘힙";
const COMMON_ZH_PUNCT: &str = "，。！？；：“”‘’（）【】《》、—…·￥";

/// Text preview slice returned to the frontend.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub text: String,
    pub next_offset: Option<u64>,
    pub size: u64,
    pub plain: bool,
    pub revision: String,
    pub encoding: String,
    pub eol: String,
    pub readonly: bool,
    pub editable: bool,
}

// A content token, not a timestamp: touching a file does not invalidate an edit.
pub(super) fn revision(bytes: &[u8]) -> String {
    let mut a = 0xcbf29ce484222325_u64;
    let mut b = 0x9e3779b97f4a7c15_u64;
    for &byte in bytes {
        a = (a ^ u64::from(byte)).wrapping_mul(0x100000001b3);
        b = b
            .rotate_left(7)
            .wrapping_add(a)
            .wrapping_mul(0x9e3779b185ebca87);
    }
    format!("{:x}-{a:016x}{b:016x}", bytes.len())
}

pub(super) fn line_endings(text: &str) -> &'static str {
    let mut bytes = text.bytes().peekable();
    let mut eol = "none";
    while let Some(byte) = bytes.next() {
        let current = match byte {
            b'\r' if bytes.next_if_eq(&b'\n').is_some() => "crlf",
            b'\r' => return "mixed",
            b'\n' => "lf",
            _ => continue,
        };
        if eol != "none" && current != eol {
            return "mixed";
        }
        eol = current;
    }
    eol
}

/// Reads a bounded text preview starting at `offset` from an already-opened regular `file`.
///
/// Files up to 1 MiB are read in one shot for frontend syntax highlighting unless any line exceeds
/// 16 KiB. Larger files are forced to `plain = true` and paged in chunks of up to ~256 KiB aligned
/// on UTF-8 character boundaries.
pub fn read(mut file: File, offset: u64) -> Result<Preview, String> {
    let metadata = file.metadata().map_err(|_| "read")?;
    let readonly = metadata.permissions().readonly();
    let size = metadata.len();
    if offset > size || (size > 0 && offset == size) {
        return Err("read".into());
    }

    file.seek(SeekFrom::Start(offset))
        .map_err(|_| "read".to_string())?;

    let remaining = size - offset;
    let read_limit = if size <= FULL_READ_LIMIT {
        remaining
    } else {
        remaining.min(PAGE_READ_LIMIT)
    };

    let cap = usize::try_from(read_limit).map_err(|_| "read".to_string())?;
    // Reserve +1 so `read_to_end` hits `Take`'s zero limit without reallocating at exact `cap`.
    let mut buf = Vec::with_capacity(cap.saturating_add(1));
    file.by_ref()
        .take(read_limit)
        .read_to_end(&mut buf)
        .map_err(|_| "read".to_string())?;

    // Concurrent truncation to <= offset leaves nothing to read for a non-empty range.
    if buf.is_empty() && size != 0 {
        return Err("read".into());
    }

    // Paged previews only fingerprint the bounded slice and are never writable.
    let revision = revision(&buf);
    let bom =
        encoding_rs::Encoding::for_bom(&buf).filter(|_| offset == 0 && size <= FULL_READ_LIMIT);
    let (text, next_offset, encoding) = if let Some((codec, prefix)) = bom {
        let (text, invalid) = codec.decode_without_bom_handling(&buf[prefix..]);
        if invalid {
            return Err("binary".into());
        }
        let encoding = if codec == encoding_rs::UTF_16LE {
            "utf-16le"
        } else if codec == encoding_rs::UTF_16BE {
            "utf-16be"
        } else {
            "utf-8-bom"
        };
        (text.into_owned(), None, encoding)
    } else {
        let hit_eof = (buf.len() as u64) < read_limit || offset + (buf.len() as u64) >= size;
        match decode_chunk(&buf, offset, hit_eof) {
            Ok((text, next_offset)) => (text, next_offset, "utf-8"),
            Err(err) if offset == 0 && size <= FULL_READ_LIMIT => {
                if let Some((text, legacy)) = decode_legacy(&buf) {
                    (text, None, legacy)
                } else {
                    return Err(err);
                }
            }
            Err(err) => return Err(err),
        }
    };
    if text.contains('\0') {
        return Err("binary".into());
    }
    let plain = size > FULL_READ_LIMIT || has_long_line(&text);
    let legacy = matches!(encoding, "gb18030" | "euc-kr");

    Ok(Preview {
        revision,
        encoding: encoding.into(),
        eol: line_endings(&text).into(),
        readonly,
        editable: offset == 0
            && !plain
            && next_offset.is_none()
            && !readonly
            && !legacy
            && size <= FULL_READ_LIMIT,
        text,
        next_offset,
        size,
        plain,
    })
}

fn decode_chunk(buf: &[u8], offset: u64, hit_eof: bool) -> Result<(String, Option<u64>), String> {
    match std::str::from_utf8(buf) {
        Ok(text) => {
            let next_offset = if hit_eof {
                None
            } else {
                Some(offset + text.len() as u64)
            };
            Ok((text.to_owned(), next_offset))
        }
        Err(utf8_err) => {
            if hit_eof || utf8_err.error_len().is_some() {
                return Err("binary".into());
            }

            let valid_len = utf8_err.valid_up_to();
            if valid_len == 0 {
                return Err("binary".into());
            }

            let text = std::str::from_utf8(&buf[..valid_len]).map_err(|_| "binary".to_string())?;
            Ok((text.to_owned(), Some(offset + valid_len as u64)))
        }
    }
}

fn has_binary_control(text: &str) -> bool {
    text.chars().any(|c| {
        let code = c as u32;
        code == 0 || code == 0x7f || (code < 0x20 && !matches!(c, '\t' | '\n' | '\r' | '\x0c'))
    })
}

fn decode_legacy(buf: &[u8]) -> Option<(String, &'static str)> {
    if buf.is_empty() || buf.contains(&0) {
        return None;
    }
    let (gb_text, gb_invalid) = encoding_rs::GB18030.decode_without_bom_handling(buf);
    let gb_valid = !gb_invalid && !has_binary_control(&gb_text);
    let mut non_ascii = 0usize;
    let mut hanzi = 0usize;
    let mut punct = 0usize;
    if gb_valid {
        for ch in gb_text.chars() {
            if (ch as u32) < 0x80 {
                continue;
            }
            non_ascii += 1;
            if COMMON_HANZI.contains(ch) {
                hanzi += 1;
            } else if COMMON_ZH_PUNCT.contains(ch) {
                punct += 1;
            }
        }
    }

    let (kr_text, kr_invalid) = encoding_rs::EUC_KR.decode_without_bom_handling(buf);
    if !kr_invalid && !has_binary_control(&kr_text) {
        let mut kr_non_ascii = 0usize;
        let mut hangul = 0usize;
        let mut hanja = 0usize;
        for ch in kr_text.chars() {
            let code = ch as u32;
            if code < 0x80 {
                continue;
            }
            kr_non_ascii += 1;
            if COMMON_HANGUL.contains(ch) {
                hangul += 1;
            } else if (0x4e00..=0x9fff).contains(&code) || (0xf900..=0xfaff).contains(&code) {
                hanja += 1;
            }
        }
        if hangul >= 2 && hangul > hanzi + hanja && (kr_non_ascii < 8 || hangul * 4 >= kr_non_ascii)
        {
            return Some((kr_text.into_owned(), "euc-kr"));
        }
    }

    if gb_valid && hanzi >= 2 && (non_ascii < 8 || (hanzi + punct) * 4 >= non_ascii) {
        return Some((gb_text.into_owned(), "gb18030"));
    }
    None
}

fn has_long_line(text: &str) -> bool {
    text.lines().any(|line| line.len() > LONG_LINE_LIMIT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{self, OpenOptions};
    use std::io::Write;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

    struct TempFile {
        path: PathBuf,
    }

    impl TempFile {
        fn new(bytes: &[u8]) -> Self {
            let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let path = std::env::temp_dir().join(format!(
                "jance_preview_test_{}_{}_{}.tmp",
                std::process::id(),
                nanos,
                seq
            ));
            let mut f = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
                .expect("create temp test file");
            f.write_all(bytes).expect("write temp test file");
            f.flush().expect("flush temp test file");
            Self { path }
        }

        fn open(&self) -> File {
            File::open(&self.path).expect("open temp test file")
        }
    }

    impl Drop for TempFile {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.path);
        }
    }

    #[test]
    fn reads_utf16_and_strips_utf8_bom() {
        for input in [
            b"\xff\xfeA\x00".as_slice(),
            b"\xfe\xff\x00A",
            b"\xef\xbb\xbfA",
        ] {
            let tmp = TempFile::new(input);
            assert_eq!(read(tmp.open(), 0).unwrap().text, "A");
        }
    }

    #[test]
    fn empty_file_and_out_of_bounds() {
        let empty = TempFile::new(b"");
        let p = read(empty.open(), 0).unwrap();
        assert_eq!(
            p,
            Preview {
                text: String::new(),
                next_offset: None,
                size: 0,
                plain: false,
                revision: revision(b""),
                encoding: "utf-8".into(),
                eol: "none".into(),
                readonly: false,
                editable: true,
            }
        );
        assert_eq!(read(empty.open(), 1).unwrap_err(), "read");

        let small = TempFile::new(b"hello");
        assert_eq!(read(small.open(), 5).unwrap_err(), "read");
        assert_eq!(read(small.open(), 6).unwrap_err(), "read");
        assert_eq!(read(small.open(), u64::MAX).unwrap_err(), "read");
    }

    #[test]
    fn seeks_to_requested_offset_regardless_of_file_cursor() {
        let file = TempFile::new(b"abcdef");
        let mut handle = file.open();
        handle.seek(SeekFrom::Start(3)).unwrap();
        let p = read(handle, 0).unwrap();
        assert_eq!(p.text, "abcdef");
        assert_eq!(p.next_offset, None);
        assert!(!p.plain);
    }

    #[test]
    fn exact_one_mib_utf8_reads_at_once() {
        let mut line = "a".repeat(63);
        line.push('\n');
        let content = line.repeat((FULL_READ_LIMIT as usize) / line.len());
        assert_eq!(content.len(), FULL_READ_LIMIT as usize);

        let file = TempFile::new(content.as_bytes());
        let p = read(file.open(), 0).unwrap();
        assert_eq!(p.size, FULL_READ_LIMIT);
        assert_eq!(p.next_offset, None);
        assert!(!p.plain);
        assert_eq!(p.text, content);
    }

    #[test]
    fn long_line_sets_plain() {
        let exact = format!("{}\n", "a".repeat(LONG_LINE_LIMIT));
        let exact_file = TempFile::new(exact.as_bytes());
        let p = read(exact_file.open(), 0).unwrap();
        assert!(!p.plain);
        assert_eq!(p.next_offset, None);

        let crlf_exact = format!("{}\r\n", "a".repeat(LONG_LINE_LIMIT));
        let crlf_file = TempFile::new(crlf_exact.as_bytes());
        assert!(!read(crlf_file.open(), 0).unwrap().plain);

        let over = format!("ok\n{}\n", "a".repeat(LONG_LINE_LIMIT + 1));
        let over_file = TempFile::new(over.as_bytes());
        let p = read(over_file.open(), 0).unwrap();
        assert!(p.plain);
        assert!(!p.editable);
        assert_eq!(p.next_offset, None);
    }

    #[test]
    fn paginates_over_one_mib_preserving_utf8_boundaries() {
        let mut content = String::new();
        content.push_str(&format!("{}\n", "a".repeat(255)).repeat(1023));
        content.push_str(&format!("{}\n", "a".repeat(252)));
        // 262_141..262_145 straddles the 256 KiB boundary with a 4-byte emoji.
        content.push_str("🦀\n");
        content.push_str(&format!("{}\n", "b".repeat(255)).repeat(1023));
        content.push_str(&format!("{}\n", "b".repeat(249)));
        // 524_284..524_287 straddles the next boundary with a 3-byte character.
        content.push_str("中\n");
        content.push_str(&format!("{}\n", "c".repeat(255)).repeat(2050));
        assert!(content.len() > FULL_READ_LIMIT as usize);

        let file = TempFile::new(content.as_bytes());
        let mut collected = String::new();
        let mut offset = 0;
        let mut page_offsets = Vec::new();

        loop {
            let page = read(file.open(), offset).unwrap();
            assert!(page.plain);
            assert!(!page.editable);
            assert_eq!(page.size, content.len() as u64);
            assert!(page.text.len() <= PAGE_READ_LIMIT as usize);
            collected.push_str(&page.text);
            match page.next_offset {
                Some(next) => {
                    assert!(next > offset);
                    page_offsets.push(next);
                    offset = next;
                }
                None => break,
            }
        }

        assert_eq!(page_offsets[0], 262_141);
        assert_eq!(page_offsets[1], 524_284);
        assert_eq!(collected, content);
    }

    #[test]
    fn rejects_nul_and_invalid_utf8() {
        let nul_small = TempFile::new(b"hello\0world");
        assert_eq!(read(nul_small.open(), 0).unwrap_err(), "binary");

        let bad_utf8 = TempFile::new(b"hello\xffworld");
        assert_eq!(read(bad_utf8.open(), 0).unwrap_err(), "binary");

        let truncated_eof = TempFile::new(&[b'a', 0xE4, 0xB8]);
        assert_eq!(read(truncated_eof.open(), 0).unwrap_err(), "binary");

        let mut big_with_nul = vec![b'a'; (FULL_READ_LIMIT as usize) + 16];
        big_with_nul[(PAGE_READ_LIMIT as usize) + 10] = 0;
        let big_nul_file = TempFile::new(&big_with_nul);
        let p1 = read(big_nul_file.open(), 0).unwrap();
        assert!(p1.plain);
        let next = p1.next_offset.unwrap();
        assert_eq!(next, PAGE_READ_LIMIT);
        assert_eq!(read(big_nul_file.open(), next).unwrap_err(), "binary");

        let mut big_bad_eof = vec![b'a'; (FULL_READ_LIMIT as usize) + 2];
        big_bad_eof[FULL_READ_LIMIT as usize] = 0xE4;
        big_bad_eof[(FULL_READ_LIMIT as usize) + 1] = 0xB8;
        let big_bad_file = TempFile::new(&big_bad_eof);
        let mut offset = 0;
        let mut err = None;
        loop {
            match read(big_bad_file.open(), offset) {
                Ok(p) => match p.next_offset {
                    Some(n) => offset = n,
                    None => break,
                },
                Err(e) => {
                    err = Some(e);
                    break;
                }
            }
        }
        assert_eq!(err.as_deref(), Some("binary"));
    }

    #[test]
    fn decodes_gb18030_and_euc_kr_read_only_without_breaking_binary_detection() {
        let (gb_bytes, _, _) = encoding_rs::GB18030.encode("配置说明：你好，世界\r\n");
        let gb_file = TempFile::new(&gb_bytes);
        let gb = read(gb_file.open(), 0).unwrap();
        assert_eq!(gb.encoding, "gb18030");
        assert_eq!(gb.eol, "crlf");
        assert_eq!(gb.text, "配置说明：你好，世界\r\n");
        assert!(!gb.editable);

        let (kr_bytes, _, _) = encoding_rs::EUC_KR.encode("안녕하세요 파일 설정입니다\n");
        let kr_file = TempFile::new(&kr_bytes);
        let kr = read(kr_file.open(), 0).unwrap();
        assert_eq!(kr.encoding, "euc-kr");
        assert_eq!(kr.eol, "lf");
        assert_eq!(kr.text, "안녕하세요 파일 설정입니다\n");
        assert!(!kr.editable);

        let ctrl_mixed = [gb_bytes.as_ref(), b"\x07\x08"].concat();
        let ctrl_file = TempFile::new(&ctrl_mixed);
        assert_eq!(read(ctrl_file.open(), 0).unwrap_err(), "binary");
    }
}
