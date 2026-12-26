/**
 * Node-name geolocation without calling an external service.
 *
 * Subscriptions rarely carry machine-readable locations. We infer only an
 * explicit country / city token from the label; uncertain labels stay unknown.
 * The returned location is a display region, never used for routing decisions.
 */

// [ISO alpha-2, Chinese display name, continent, latitude, longitude, China label + searchable aliases]
const COUNTRY_DATA = [
  ['HK', '中国香港', 'Asia', 22.3193, 114.1694, '中国香港 香港 HongKong HKG'],
  ['MO', '中国澳门', 'Asia', 22.1987, 113.5439, '中国澳门 澳门 Macao Macau MFM'],
  ['TW', '中国台湾', 'Asia', 25.033, 121.5654, '中国台湾 台湾 台北 新北 桃园 台中 高雄 Taiwan Taipei TPE TWN'],
  ['CN', '中国大陆', 'Asia', 35.8617, 104.1954, '中国大陆 中国内地 内地 回国 直连回国 中国 China Mainland'],
  ['JP', '日本', 'Asia', 36.2048, 138.2529, '日本 东京 大阪 名古屋 埼玉 横滨 福冈 札幌 仙台 冲绳 Japan Tokyo Osaka Nagoya Saitama Yokohama Fukuoka Sapporo Sendai Okinawa JP JPN'],
  ['SG', '新加坡', 'Asia', 1.3521, 103.8198, '新加坡 狮城 坡县 狮城 Singapore SG SGP'],
  ['KR', '韩国', 'Asia', 36.5, 127.8, '韩国 首尔 春川 釜山 仁川 大邱 光州 SouthKorea Korea Seoul Busan Incheon Daegu KR KOR'],
  ['KP', '朝鲜', 'Asia', 40.34, 127.51, '朝鲜 平壤 NorthKorea DPRK'],
  ['US', '美国', 'North America', 39.8283, -98.5795, '美国 美西 美东 美中 洛杉矶 圣何塞 硅谷 纽约 西雅图 芝加哥 达拉斯 凤凰城 弗吉尼亚 迈阿密 亚特兰大 波特兰 拉斯维加斯 波士顿 华盛顿 休斯顿 丹佛 圣路易斯 旧金山 加州 俄勒冈 德克萨斯 新泽西 费利蒙 奥兰多 西雅图 洛杉矶 洛杉矶 盐湖城 堪萨斯 俄亥俄 UnitedStates America USA US 美利坚'],
  ['CA', '加拿大', 'North America', 56.1304, -106.3468, '加拿大 多伦多 温哥华 蒙特利尔 卡尔加里 渥太华 埃德蒙顿 温尼伯 魁北克 Canada Toronto Vancouver Montreal Calgary Ottawa Edmonton CA CAN'],
  ['GB', '英国', 'Europe', 54.0, -2.5, '英国 伦敦 英格兰 曼彻斯特 伯明翰 苏格兰 爱尔兰海 UnitedKingdom Britain UK England London Manchester Birmingham Scotland GB GBR'],
  ['DE', '德国', 'Europe', 51.1657, 10.4515, '德国 法兰克福 柏林 慕尼黑 纽伦堡 杜塞尔多夫 斯图加特 汉堡 科隆 Germany Frankfurt Berlin Munich Nuremberg Dusseldorf Stuttgart Hamburg DE DEU'],
  ['FR', '法国', 'Europe', 46.2276, 2.2137, '法国 巴黎 马赛 里昂 图卢兹 尼斯 France Paris Marseille Lyon Toulouse Nice FR FRA'],
  ['NL', '荷兰', 'Europe', 52.1326, 5.2913, '荷兰 阿姆斯特丹 鹿特丹 海牙 Netherlands Holland Amsterdam Rotterdam TheHague NL NLD'],
  ['AU', '澳大利亚', 'Oceania', -25.2744, 133.7751, '澳大利亚 澳洲 悉尼 墨尔本 布里斯班 珀斯 阿德莱德 堪培拉 Australia Aussie Sydney Melbourne Brisbane Perth Adelaide Canberra AU AUS'],
  ['NZ', '新西兰', 'Oceania', -41.2865, 174.7762, '新西兰 奥克兰 惠灵顿 基督城 NewZealand Auckland Wellington NZ NZL'],
  ['RU', '俄罗斯', 'Europe/Asia', 61.524, 105.3188, '俄罗斯 莫斯科 圣彼得堡 符拉迪沃斯托克 海参崴 新西伯利亚 叶卡捷琳堡 Russia Moscow SaintPetersburg Vladivostok RU RUS'],
  ['UA', '乌克兰', 'Europe', 48.3794, 31.1656, '乌克兰 基辅 哈尔科夫 Ukraine Kyiv Kiev UA UKR'],
  ['BY', '白俄罗斯', 'Europe', 53.7098, 27.9534, '白俄罗斯 明斯克 Belarus Minsk BY BLR'],
  ['PL', '波兰', 'Europe', 51.9194, 19.1451, '波兰 华沙 克拉科夫 Poland Warsaw PL POL'],
  ['CZ', '捷克', 'Europe', 49.8175, 15.473, '捷克 布拉格 Czechia CzechRepublic Prague CZ CZE'],
  ['SK', '斯洛伐克', 'Europe', 48.669, 19.699, '斯洛伐克 布拉迪斯拉发 Slovakia Bratislava SK SVK'],
  ['HU', '匈牙利', 'Europe', 47.1625, 19.5033, '匈牙利 布达佩斯 Hungary Budapest HU HUN'],
  ['RO', '罗马尼亚', 'Europe', 45.9432, 24.9668, '罗马尼亚 布加勒斯特 Romania Bucharest RO ROU'],
  ['BG', '保加利亚', 'Europe', 42.7339, 25.4858, '保加利亚 索非亚 Bulgaria Sofia BG BGR'],
  ['RS', '塞尔维亚', 'Europe', 44.0165, 21.0059, '塞尔维亚 贝尔格莱德 Serbia Belgrade RS SRB'],
  ['HR', '克罗地亚', 'Europe', 44.75, 15.64, '克罗地亚 萨格勒布 Croatia Zagreb HR HRV'],
  ['SI', '斯洛文尼亚', 'Europe', 46.1512, 14.9955, '斯洛文尼亚 Slovenia SI'],
  ['BA', '波黑', 'Europe', 44.2, 17.8, '波斯尼亚 黑塞哥维那 波黑 Bosnia Herzegovina BA'],
  ['ME', '黑山', 'Europe', 42.7, 19.37, '黑山共和国 Montenegro Podgorica'],
  ['MK', '北马其顿', 'Europe', 41.6, 21.7, '北马其顿 NorthMacedonia'],
  ['AL', '阿尔巴尼亚', 'Europe', 41.15, 20.17, '阿尔巴尼亚 Albania Tirana AL'],
  ['MD', '摩尔多瓦', 'Europe', 47.4, 28.38, '摩尔多瓦 Moldova Chisinau MD'],
  ['LT', '立陶宛', 'Europe', 55.1694, 23.8813, '立陶宛 Lithuania Vilnius LT'],
  ['LV', '拉脱维亚', 'Europe', 56.8796, 24.6032, '拉脱维亚 Latvia Riga LV'],
  ['EE', '爱沙尼亚', 'Europe', 58.5953, 25.0136, '爱沙尼亚 Estonia Tallinn EE'],
  ['FI', '芬兰', 'Europe', 61.9241, 25.7482, '芬兰 赫尔辛基 Finland Helsinki FI FIN'],
  ['SE', '瑞典', 'Europe', 60.1282, 18.6435, '瑞典 斯德哥尔摩 Sweden Stockholm SE SWE'],
  ['NO', '挪威', 'Europe', 60.472, 8.4689, '挪威 奥斯陆 Norway Oslo NO NOR'],
  ['DK', '丹麦', 'Europe', 56.2639, 9.5018, '丹麦 哥本哈根 Denmark Copenhagen DK DNK'],
  ['IS', '冰岛', 'Europe', 64.9631, -19.0208, '冰岛 雷克雅未克 Iceland Reykjavik'],
  ['IE', '爱尔兰', 'Europe', 53.1424, -7.6921, '爱尔兰 都柏林 Ireland Dublin IE IRL'],
  ['PT', '葡萄牙', 'Europe', 39.3999, -8.2245, '葡萄牙 里斯本 波尔图 Portugal Lisbon Porto PT PRT'],
  ['ES', '西班牙', 'Europe', 40.4637, -3.7492, '西班牙 马德里 巴塞罗那 Spain Madrid Barcelona ES ESP'],
  ['IT', '意大利', 'Europe', 41.8719, 12.5674, '意大利 米兰 罗马 都灵 Italy Milan Rome Turin IT ITA'],
  ['CH', '瑞士', 'Europe', 46.8182, 8.2275, '瑞士 苏黎世 日内瓦 Switzerland Zurich Geneva CH CHE'],
  ['AT', '奥地利', 'Europe', 47.5162, 14.5501, '奥地利 维也纳 Austria Vienna AT AUT'],
  ['BE', '比利时', 'Europe', 50.8503, 4.3517, '比利时 布鲁塞尔 Belgium Brussels BE BEL'],
  ['LU', '卢森堡', 'Europe', 49.8153, 6.1296, '卢森堡 Luxembourg LU'],
  ['MT', '马耳他', 'Europe', 35.8989, 14.5146, '马耳他 Malta'],
  ['MC', '摩纳哥', 'Europe', 43.7384, 7.4246, '摩纳哥 Monaco'],
  ['AD', '安道尔', 'Europe', 42.5063, 1.5218, '安道尔 Andorra'],
  ['LI', '列支敦士登', 'Europe', 47.141, 9.5209, '列支敦士登 Liechtenstein'],
  ['SM', '圣马力诺', 'Europe', 43.9424, 12.4578, '圣马力诺 SanMarino'],
  ['VA', '梵蒂冈', 'Europe', 41.9029, 12.4534, '梵蒂冈 Vatican'],
  ['GR', '希腊', 'Europe', 39.0742, 21.8243, '希腊 雅典 Greece Athens GR GRC'],
  ['CY', '塞浦路斯', 'Europe', 35.1264, 33.4299, '塞浦路斯 Cyprus Nicosia CY CYP'],
  ['TR', '土耳其', 'Europe/Asia', 38.9637, 35.2433, '土耳其 伊斯坦布尔 安卡拉 Turkey Istanbul Ankara TR TUR'],
  ['GE', '格鲁吉亚', 'Europe/Asia', 42.3154, 43.3569, '格鲁吉亚 Georgia Tbilisi GE'],
  ['AM', '亚美尼亚', 'Europe/Asia', 40.0691, 45.0382, '亚美尼亚 Armenia Yerevan'],
  ['AZ', '阿塞拜疆', 'Europe/Asia', 40.1431, 47.5769, '阿塞拜疆 Azerbaijan Baku AZ'],
  ['KZ', '哈萨克斯坦', 'Asia', 48.0196, 66.9237, '哈萨克斯坦 阿拉木图 Kazakhstan Almaty KZ KAZ'],
  ['UZ', '乌兹别克斯坦', 'Asia', 41.3775, 64.5853, '乌兹别克斯坦 塔什干 Uzbekistan Tashkent UZ'],
  ['TM', '土库曼斯坦', 'Asia', 38.97, 59.56, '土库曼斯坦 Turkmenistan TM'],
  ['KG', '吉尔吉斯斯坦', 'Asia', 41.2044, 74.7661, '吉尔吉斯斯坦 Kyrgyzstan KG'],
  ['TJ', '塔吉克斯坦', 'Asia', 38.861, 71.2761, '塔吉克斯坦 Tajikistan TJ'],
  ['MN', '蒙古', 'Asia', 46.8625, 103.8467, '蒙古 乌兰巴托 Mongolia Ulaanbaatar MN MNG'],
  ['IN', '印度', 'Asia', 20.5937, 78.9629, '印度 孟买 新德里 班加罗尔 钦奈 India Mumbai NewDelhi Bangalore Chennai IN IND'],
  ['PK', '巴基斯坦', 'Asia', 30.3753, 69.3451, '巴基斯坦 卡拉奇 伊斯兰堡 Pakistan Karachi Islamabad PK PAK'],
  ['BD', '孟加拉国', 'Asia', 23.685, 90.3563, '孟加拉国 孟加拉 达卡 Bangladesh Dhaka BD BGD'],
  ['LK', '斯里兰卡', 'Asia', 7.8731, 80.7718, '斯里兰卡 科伦坡 SriLanka Colombo LK'],
  ['NP', '尼泊尔', 'Asia', 28.3949, 84.124, '尼泊尔 加德满都 Nepal Kathmandu NP'],
  ['BT', '不丹', 'Asia', 27.5142, 90.4336, '不丹 Bhutan BT'],
  ['MV', '马尔代夫', 'Asia', 3.2028, 73.2207, '马尔代夫 Maldives MV'],
  ['MM', '缅甸', 'Asia', 21.9162, 95.956, '缅甸 仰光 Myanmar Burma Yangon MM'],
  ['TH', '泰国', 'Asia', 15.87, 100.9925, '泰国 曼谷 清迈 Thailand Bangkok ChiangMai TH THA'],
  ['VN', '越南', 'Asia', 14.0583, 108.2772, '越南 胡志明 河内 岘港 Vietnam Hanoi HoChiMinh Danang VN VNM'],
  ['LA', '老挝', 'Asia', 19.8563, 102.4955, '老挝 万象 Laos Vientiane'],
  ['KH', '柬埔寨', 'Asia', 12.5657, 104.991, '柬埔寨 金边 Cambodia PhnomPenh KH KHM'],
  ['BN', '文莱', 'Asia', 4.5353, 114.7277, '文莱 Brunei BN'],
  ['MY', '马来西亚', 'Asia', 4.2105, 101.9758, '马来西亚 大马 吉隆坡 新山 槟城 Malaysia KualaLumpur Johor Penang MY MYS'],
  ['ID', '印度尼西亚', 'Asia', 0.7893, 113.9213, '印度尼西亚 印尼 雅加达 泗水 巴厘岛 Indonesia Jakarta Surabaya Bali ID IDN'],
  ['PH', '菲律宾', 'Asia', 12.8797, 121.774, '菲律宾 马尼拉 宿务 Philippines Manila Cebu PH PHL'],
  ['TL', '东帝汶', 'Asia', -8.87, 125.73, '东帝汶 TimorLeste TL'],
  ['JO', '约旦', 'Asia', 30.5852, 36.2384, '约旦 Jordan Amman JO'],
  ['IL', '以色列', 'Asia', 31.0461, 34.8516, '以色列 特拉维夫 Israel TelAviv IL ISR'],
  ['PS', '巴勒斯坦', 'Asia', 31.95, 35.23, '巴勒斯坦 Palestine'],
  ['LB', '黎巴嫩', 'Asia', 33.8547, 35.8623, '黎巴嫩 Lebanon Beirut LB'],
  ['SY', '叙利亚', 'Asia', 34.8021, 38.9968, '叙利亚 Syria'],
  ['IR', '伊朗', 'Asia', 32.4279, 53.688, '伊朗 德黑兰 Iran Tehran IR IRN'],
  ['IQ', '伊拉克', 'Asia', 33.2232, 43.6793, '伊拉克 Iraq Baghdad IQ'],
  ['KW', '科威特', 'Asia', 29.3117, 47.4818, '科威特 Kuwait'],
  ['SA', '沙特阿拉伯', 'Asia', 23.8859, 45.0792, '沙特阿拉伯 沙特 利雅得 SaudiArabia Riyadh SA SAU'],
  ['QA', '卡塔尔', 'Asia', 25.3548, 51.1839, '卡塔尔 多哈 Qatar Doha QA QAT'],
  ['BH', '巴林', 'Asia', 25.93, 50.6377, '巴林 Bahrain'],
  ['AE', '阿联酋', 'Asia', 23.4241, 53.8478, '阿联酋 迪拜 阿布扎比 UAE Dubai AbuDhabi AE ARE'],
  ['OM', '阿曼', 'Asia', 21.0, 57.0, '阿曼 Oman Muscat OM'],
  ['YE', '也门', 'Asia', 15.55, 48.52, '也门 Yemen'],
  ['EG', '埃及', 'Africa', 26.8206, 30.8025, '埃及 开罗 Egypt Cairo EG EGY'],
  ['LY', '利比亚', 'Africa', 26.3351, 17.2283, '利比亚 Libya'],
  ['TN', '突尼斯', 'Africa', 33.8869, 9.5375, '突尼斯 Tunisia'],
  ['DZ', '阿尔及利亚', 'Africa', 28.0339, 1.6596, '阿尔及利亚 Algeria Algiers'],
  ['MA', '摩洛哥', 'Africa', 31.7917, -7.0926, '摩洛哥 Morocco'],
  ['SD', '苏丹', 'Africa', 12.8628, 30.2176, '苏丹 Sudan'],
  ['SS', '南苏丹', 'Africa', 7.8699, 29.6694, '南苏丹 SouthSudan'],
  ['ET', '埃塞俄比亚', 'Africa', 9.145, 40.4897, '埃塞俄比亚 Ethiopia AddisAbaba'],
  ['ER', '厄立特里亚', 'Africa', 15.1794, 39.7823, '厄立特里亚 Eritrea'],
  ['DJ', '吉布提', 'Africa', 11.8251, 42.5903, '吉布提 Djibouti'],
  ['SO', '索马里', 'Africa', 5.1521, 46.1996, '索马里 Somalia'],
  ['KE', '肯尼亚', 'Africa', -0.0236, 37.9062, '肯尼亚 内罗毕 Kenya Nairobi KE KEN'],
  ['UG', '乌干达', 'Africa', 1.3733, 32.2903, '乌干达 Uganda'],
  ['TZ', '坦桑尼亚', 'Africa', -6.369, 34.8888, '坦桑尼亚 Tanzania'],
  ['RW', '卢旺达', 'Africa', -1.94, 29.87, '卢旺达 Rwanda'],
  ['BI', '布隆迪', 'Africa', -3.37, 29.92, '布隆迪 Burundi'],
  ['CD', '刚果民主共和国', 'Africa', -4.0383, 21.7587, '刚果金 刚果民主共和国 DRCongo'],
  ['CG', '刚果共和国', 'Africa', -0.228, 15.827, '刚果布 刚果共和国 Congo'],
  ['GA', '加蓬', 'Africa', -0.8037, 11.6094, '加蓬 Gabon'],
  ['GQ', '赤道几内亚', 'Africa', 1.65, 10.27, '赤道几内亚 EquatorialGuinea'],
  ['CM', '喀麦隆', 'Africa', 7.3697, 12.3547, '喀麦隆 Cameroon'],
  ['CF', '中非', 'Africa', 6.61, 20.94, '中非共和国 CentralAfricanRepublic'],
  ['TD', '乍得', 'Africa', 15.45, 18.73, '乍得 Chad'],
  ['NE', '尼日尔', 'Africa', 17.6, 8.08, '尼日尔 Niger'],
  ['NG', '尼日利亚', 'Africa', 9.082, 8.6753, '尼日利亚 拉各斯 阿布贾 Nigeria Lagos Abuja NG NGA'],
  ['BJ', '贝宁', 'Africa', 9.3077, 2.3158, '贝宁 Benin'],
  ['TG', '多哥', 'Africa', 8.62, 0.82, '多哥 Togo'],
  ['GH', '加纳', 'Africa', 7.9465, -1.0232, '加纳 Ghana'],
  ['CI', '科特迪瓦', 'Africa', 7.54, -5.5471, '科特迪瓦 IvoryCoast'],
  ['LR', '利比里亚', 'Africa', 6.43, -9.43, '利比里亚 Liberia'],
  ['SL', '塞拉利昂', 'Africa', 8.46, -11.78, '塞拉利昂 SierraLeone'],
  ['GN', '几内亚', 'Africa', 9.9456, -9.6966, '几内亚 Guinea'],
  ['GW', '几内亚比绍', 'Africa', 11.8037, -15.1804, '几内亚比绍 GuineaBissau'],
  ['SN', '塞内加尔', 'Africa', 14.4974, -14.4524, '塞内加尔 Senegal'],
  ['GM', '冈比亚', 'Africa', 13.4432, -15.3101, '冈比亚 Gambia'],
  ['ML', '马里', 'Africa', 17.57, -3.996, '马里共和国 Mali'],
  ['BF', '布基纳法索', 'Africa', 12.24, -1.56, '布基纳法索 BurkinaFaso'],
  ['MR', '毛里塔尼亚', 'Africa', 21.0079, -10.9408, '毛里塔尼亚 Mauritania'],
  ['CV', '佛得角', 'Africa', 15.12, -23.605, '佛得角 CapeVerde'],
  ['ZA', '南非', 'Africa', -30.5595, 22.9375, '南非 约翰内斯堡 开普敦 SouthAfrica Johannesburg CapeTown ZA ZAF'],
  ['NA', '纳米比亚', 'Africa', -22.9576, 18.4904, '纳米比亚 Namibia'],
  ['BW', '博茨瓦纳', 'Africa', -22.3285, 24.6849, '博茨瓦纳 Botswana'],
  ['ZW', '津巴布韦', 'Africa', -19.0154, 29.1549, '津巴布韦 Zimbabwe'],
  ['ZM', '赞比亚', 'Africa', -13.1339, 27.8493, '赞比亚 Zambia'],
  ['MW', '马拉维', 'Africa', -13.2543, 34.3015, '马拉维 Malawi'],
  ['MZ', '莫桑比克', 'Africa', -18.6657, 35.5296, '莫桑比克 Mozambique'],
  ['AO', '安哥拉', 'Africa', -11.2027, 17.8739, '安哥拉 Angola'],
  ['LS', '莱索托', 'Africa', -29.61, 28.23, '莱索托 Lesotho'],
  ['SZ', '斯威士兰', 'Africa', -26.52, 31.46, '斯威士兰 史瓦帝尼 Eswatini'],
  ['MG', '马达加斯加', 'Africa', -18.7669, 46.8691, '马达加斯加 Madagascar'],
  ['MU', '毛里求斯', 'Africa', -20.3484, 57.5522, '毛里求斯 Mauritius'],
  ['SC', '塞舌尔', 'Africa', -4.6796, 55.492, '塞舌尔 Seychelles'],
  ['MX', '墨西哥', 'North America', 23.6345, -102.5528, '墨西哥 墨西哥城 Mexico MexicoCity MX MEX'],
  ['GT', '危地马拉', 'North America', 15.7835, -90.2308, '危地马拉 Guatemala'],
  ['BZ', '伯利兹', 'North America', 17.1899, -88.4976, '伯利兹 Belize'],
  ['SV', '萨尔瓦多', 'North America', 13.69, -89.22, '萨尔瓦多 ElSalvador'],
  ['HN', '洪都拉斯', 'North America', 15.2, -86.24, '洪都拉斯 Honduras'],
  ['NI', '尼加拉瓜', 'North America', 12.8654, -85.2072, '尼加拉瓜 Nicaragua'],
  ['CR', '哥斯达黎加', 'North America', 9.7489, -83.7534, '哥斯达黎加 CostaRica'],
  ['PA', '巴拿马', 'North America', 8.538, -80.7821, '巴拿马 Panama'],
  ['CU', '古巴', 'North America', 21.5218, -77.7812, '古巴 Cuba'],
  ['JM', '牙买加', 'North America', 18.1096, -77.2975, '牙买加 Jamaica'],
  ['HT', '海地', 'North America', 18.97, -72.29, '海地 Haiti'],
  ['DO', '多米尼加', 'North America', 18.7357, -70.1627, '多米尼加共和国 DominicanRepublic'],
  ['PR', '波多黎各', 'North America', 18.22, -66.59, '波多黎各 PuertoRico PR'],
  ['BS', '巴哈马', 'North America', 25.0343, -77.3963, '巴哈马 Bahamas'],
  ['TT', '特立尼达和多巴哥', 'North America', 10.6918, -61.2225, '特立尼达 TrinidadTobago'],
  ['BB', '巴巴多斯', 'North America', 13.1939, -59.5432, '巴巴多斯 Barbados'],
  ['LC', '圣卢西亚', 'North America', 13.91, -61.07, '圣卢西亚 SaintLucia'],
  ['GD', '格林纳达', 'North America', 12.1165, -61.679, '格林纳达 Grenada'],
  ['VC', '圣文森特和格林纳丁斯', 'North America', 13.25, -61.2, '圣文森特 SaintVincent'],
  ['AG', '安提瓜和巴布达', 'North America', 17.06, -61.8, '安提瓜 Antigua'],
  ['KN', '圣基茨和尼维斯', 'North America', 17.3, -62.75, '圣基茨 SaintKitts'],
  ['DM', '多米尼克', 'North America', 15.41, -61.37, '多米尼克 Dominica'],
  ['CO', '哥伦比亚', 'South America', 4.5709, -74.2973, '哥伦比亚 波哥大 Colombia Bogota CO COL'],
  ['VE', '委内瑞拉', 'South America', 6.4238, -66.5897, '委内瑞拉 Venezuela'],
  ['GY', '圭亚那', 'South America', 4.86, -58.93, '圭亚那 Guyana'],
  ['SR', '苏里南', 'South America', 3.9193, -56.0278, '苏里南 Suriname'],
  ['EC', '厄瓜多尔', 'South America', -1.8312, -78.1834, '厄瓜多尔 Ecuador'],
  ['PE', '秘鲁', 'South America', -9.19, -75.0152, '秘鲁 Peru Lima'],
  ['BR', '巴西', 'South America', -14.235, -51.9253, '巴西 圣保罗 里约热内卢 Brazil SaoPaulo Rio BR BRA'],
  ['BO', '玻利维亚', 'South America', -16.2902, -63.5887, '玻利维亚 Bolivia'],
  ['PY', '巴拉圭', 'South America', -23.4425, -58.4438, '巴拉圭 Paraguay'],
  ['UY', '乌拉圭', 'South America', -32.5228, -55.7658, '乌拉圭 Uruguay'],
  ['AR', '阿根廷', 'South America', -38.4161, -63.6167, '阿根廷 布宜诺斯艾利斯 Argentina BuenosAires AR ARG'],
  ['CL', '智利', 'South America', -35.6751, -71.543, '智利 圣地亚哥 Chile Santiago CL CHL'],
  ['FJ', '斐济', 'Oceania', -17.7134, 178.065, '斐济 Fiji'],
  ['PG', '巴布亚新几内亚', 'Oceania', -6.315, 143.9555, '巴布亚新几内亚 PapuaNewGuinea'],
  ['SB', '所罗门群岛', 'Oceania', -9.6457, 160.1562, '所罗门群岛 SolomonIslands'],
  ['VU', '瓦努阿图', 'Oceania', -15.3767, 166.9592, '瓦努阿图 Vanuatu'],
  ['WS', '萨摩亚', 'Oceania', -13.759, -172.1046, '萨摩亚 Samoa'],
  ['TO', '汤加', 'Oceania', -21.179, -175.1982, '汤加 Tonga'],
  ['KI', '基里巴斯', 'Oceania', 1.42, 172.98, '基里巴斯 Kiribati'],
  ['FM', '密克罗尼西亚', 'Oceania', 7.43, 150.55, '密克罗尼西亚 Micronesia'],
  ['MH', '马绍尔群岛', 'Oceania', 7.13, 171.18, '马绍尔群岛 MarshallIslands'],
  ['PW', '帕劳', 'Oceania', 7.515, 134.58, '帕劳 Palau'],
  ['NR', '瑙鲁', 'Oceania', -0.5228, 166.9315, '瑙鲁 Nauru'],
  ['TV', '图瓦卢', 'Oceania', -8.52, 179.19, '图瓦卢 Tuvalu'],
  ['XK', '科索沃', 'Europe', 42.6, 20.9, '科索沃 Kosovo'],
];

export const COUNTRIES = Object.freeze(Object.fromEntries(COUNTRY_DATA.map(([code, name, continent, lat, lng, aliases]) => [
  code,
  Object.freeze({ code, name, continent, lat, lng }),
])));

// Province capitals cover labels such as "江苏 01", while the extra cities let
// domestic nodes land at their actual city instead of stacking on one point.
const CHINESE_PLACE_DATA = [
  ['beijing', '北京', 39.9042, 116.4074, '北京 Beijing'],
  ['tianjin', '天津', 39.3434, 117.3616, '天津 Tianjin'],
  ['shanghai', '上海', 31.2304, 121.4737, '上海 Shanghai'],
  ['chongqing', '重庆', 29.563, 106.5516, '重庆 Chongqing'],
  ['shijiazhuang', '石家庄', 38.0428, 114.5149, '河北 石家庄 Hebei Shijiazhuang'],
  ['taiyuan', '太原', 37.8706, 112.5489, '山西 太原 Shanxi Taiyuan'],
  ['hohhot', '呼和浩特', 40.8424, 111.749, '内蒙古 呼和浩特 InnerMongolia Hohhot'],
  ['shenyang', '沈阳', 41.8057, 123.4315, '辽宁 沈阳 Liaoning Shenyang'],
  ['changchun', '长春', 43.8171, 125.3235, '吉林 长春 Jilin Changchun'],
  ['harbin', '哈尔滨', 45.8038, 126.5349, '黑龙江 哈尔滨 Heilongjiang Harbin'],
  ['nanjing', '南京', 32.0603, 118.7969, '江苏 南京 Jiangsu Nanjing'],
  ['hangzhou', '杭州', 30.2741, 120.1551, '浙江 杭州 Zhejiang Hangzhou'],
  ['hefei', '合肥', 31.8206, 117.2272, '安徽 合肥 Anhui Hefei'],
  ['fuzhou', '福州', 26.0745, 119.2965, '福建 福州 Fujian Fuzhou'],
  ['nanchang', '南昌', 28.682, 115.8579, '江西 南昌 Jiangxi Nanchang'],
  ['jinan', '济南', 36.6512, 117.12, '山东 济南 Shandong Jinan'],
  ['zhengzhou', '郑州', 34.7466, 113.6254, '河南 郑州 Henan Zhengzhou'],
  ['wuhan', '武汉', 30.5928, 114.3055, '湖北 武汉 Hubei Wuhan'],
  ['changsha', '长沙', 28.2282, 112.9388, '湖南 长沙 Hunan Changsha'],
  ['guangzhou', '广州', 23.1291, 113.2644, '广东 广州 Guangdong Guangzhou'],
  ['nanning', '南宁', 22.817, 108.3665, '广西 南宁 Guangxi Nanning'],
  ['haikou', '海口', 20.044, 110.1999, '海南 海口 Hainan Haikou'],
  ['chengdu', '成都', 30.5728, 104.0668, '四川 成都 Sichuan Chengdu'],
  ['guiyang', '贵阳', 26.647, 106.6302, '贵州 贵阳 Guizhou Guiyang'],
  ['kunming', '昆明', 24.8801, 102.8329, '云南 昆明 Yunnan Kunming'],
  ['lhasa', '拉萨', 29.65, 91.1, '西藏 拉萨 Tibet Lhasa'],
  ["xi'an", '西安', 34.3416, 108.9398, '陕西 西安 Shaanxi XiAn'],
  ['lanzhou', '兰州', 36.0611, 103.8343, '甘肃 兰州 Gansu Lanzhou'],
  ['xining', '西宁', 36.6171, 101.7782, '青海 西宁 Qinghai Xining'],
  ['yinchuan', '银川', 38.4872, 106.2309, '宁夏 银川 Ningxia Yinchuan'],
  ['urumqi', '乌鲁木齐', 43.8256, 87.6168, '新疆 乌鲁木齐 Xinjiang Urumqi'],
  ['shenzhen', '深圳', 22.5431, 114.0579, '深圳 Shenzhen'],
  ['dongguan', '东莞', 23.0207, 113.7518, '东莞 Dongguan'],
  ['foshan', '佛山', 23.0215, 113.1214, '佛山 Foshan'],
  ['zhuhai', '珠海', 22.271, 113.5767, '珠海 Zhuhai'],
  ['zhongshan', '中山', 22.5176, 113.3928, '中山 Zhongshan'],
  ['huizhou', '惠州', 23.1115, 114.4152, '惠州 Huizhou'],
  ['shantou', '汕头', 23.3541, 116.6819, '汕头 Shantou'],
  ['xiamen', '厦门', 24.4798, 118.0894, '厦门 Xiamen'],
  ['quanzhou', '泉州', 24.8741, 118.6757, '泉州 Quanzhou'],
  ['ningbo', '宁波', 29.8683, 121.544, '宁波 Ningbo'],
  ['wenzhou', '温州', 27.9938, 120.6994, '温州 Wenzhou'],
  ['jiaxing', '嘉兴', 30.7461, 120.7555, '嘉兴 Jiaxing'],
  ['wuxi', '无锡', 31.4912, 120.3119, '无锡 Wuxi'],
  ['suzhou', '苏州', 31.2989, 120.5853, '苏州 Suzhou'],
  ['changzhou', '常州', 31.8112, 119.9741, '常州 Changzhou'],
  ['xuzhou', '徐州', 34.2044, 117.2858, '徐州 Xuzhou'],
  ['jinhua', '金华', 29.079, 119.6474, '金华 Jinhua'],
  ['shaoxing', '绍兴', 30.03, 120.58, '绍兴 Shaoxing'],
  ['taizhou', '台州', 28.6564, 121.4208, '台州 Taizhou'],
  ['qingdao', '青岛', 36.0671, 120.3826, '青岛 Qingdao'],
  ['yantai', '烟台', 37.4638, 121.4479, '烟台 Yantai'],
  ['weifang', '潍坊', 36.7069, 119.1618, '潍坊 Weifang'],
  ['luoyang', '洛阳', 34.6197, 112.454, '洛阳 Luoyang'],
  ['guilin', '桂林', 25.2742, 110.2991, '桂林 Guilin'],
  ['sanya', '三亚', 18.2528, 109.5119, '三亚 Sanya'],
  ['dalian', '大连', 38.914, 121.6147, '大连 Dalian'],
  ['ningde', '宁德', 26.665, 119.548, '宁德 Ningde'],
  ['putian', '莆田', 25.454, 119.008, '莆田 Putian'],
  ['wulumuqi', '乌鲁木齐', 43.8256, 87.6168, '乌鲁木齐'],
];

export const CHINA_PLACES = Object.freeze(Object.fromEntries(CHINESE_PLACE_DATA.map(([key, name, lat, lng, aliases]) => [
  key,
  Object.freeze({ key, name, lat, lng, aliases }),
])));

// Manual aliases that do not begin with or contain a literal country code.
const EXTRA_COUNTRY_ALIASES = {
  GB: ['england', 'britain', 'scotland'],
};

const CHINA_MAINLAND = ['中国', '中国大陆', '中国内地', '内地', '回国', '大陆', 'cn', 'china', 'mainland'];
const SEARCH = [];
for (const [code, name, continent, lat, lng, aliases] of COUNTRY_DATA) {
  if (code === 'CN') continue;
  for (const alias of `${name} ${aliases}`.split(/\s+/)) {
    const value = normalize(alias);
    if (value.length >= 2) SEARCH.push({ value, code, raw: alias });
  }
  for (const alias of EXTRA_COUNTRY_ALIASES[code] || []) SEARCH.push({ value: normalize(alias), code, raw: alias });
}
SEARCH.sort((a, b) => b.value.length - a.value.length);
const CHINA_SEARCH = [];
for (const place of Object.values(CHINA_PLACES)) {
  for (const alias of place.aliases.split(/\s+/)) {
    const value = normalize(alias);
    if (value.length >= 2) CHINA_SEARCH.push({ value, place, raw: alias });
  }
}
CHINA_SEARCH.sort((a, b) => b.value.length - a.value.length);

function normalize(value) {
  return String(value)
    .normalize('NFKC')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[’'`]/g, '')
    .replace(/[^a-z0-9\u3400-\u9fff]+/g, '');
}

function flagCode(value) {
  const letters = [];
  for (const character of String(value)) {
    const cp = character.codePointAt(0);
    if (cp >= 0x1f1e6 && cp <= 0x1f1ff) letters.push(String.fromCharCode(65 + cp - 0x1f1e6));
    if (letters.length === 2) break;
  }
  if (letters.length !== 2) return null;
  const code = letters.join('');
  if (code === 'UK') return 'GB';
  return COUNTRIES[code] ? code : null;
}

function resultForCode(code) {
  const country = COUNTRIES[code];
  return country ? { ...country, place: null, key: country.code } : null;
}

function resultForPlace(place) {
  return { ...COUNTRIES.CN, lat: place.lat, lng: place.lng, place: place.name, key: `cn-${place.key}` };
}

function findAlias(text, rawTokens, search) {
  for (const entry of search) {
    const asciiOnly = /^[a-z0-9]+$/.test(entry.value);
    if (asciiOnly) {
      // Whole English words only: "in" must not match "Singapore".
      const candidate = entry.value.length <= 4 ? rawTokens.join(' ') : text;
      if (entry.value.length <= 4) {
        if (rawTokens.includes(entry.value)) return entry;
      } else if (candidate.includes(entry.value)) return entry;
    } else if (text.includes(entry.value)) {
      return entry;
    }
  }
  return null;
}

/**
 * @param {unknown} input node label / display name
 * @returns {{code:string,name:string,continent:string,lat:number,lng:number,place:string|null,key:string}|null}
 */
export function inferNodeGeo(input) {
  if (typeof input !== 'string' || !input.trim()) return null;
  const raw = input.slice(0, 512);
  const emoji = flagCode(raw);
  if (emoji) return resultForCode(emoji);

  // Region-name matching runs before the generic "China" rule so Hong Kong,
  // Macao and Taiwan retain their own flag and map position.
  const plainText = normalize(raw);
  const plainWithSpaces = raw
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[’'`]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\u3400-\u9fff]+/g, ' ');
  const tokens = plainWithSpaces.split(' ').filter(Boolean);
  const spaced = ` ${tokens.join(' ')} `;

  const chinaPlace = findAlias(plainText, tokens, CHINA_SEARCH);
  if (chinaPlace) return resultForPlace(chinaPlace.place);

  const country = findAlias(plainText, tokens, SEARCH);
  if (country) {
    // The alias lookup works on compact text for Chinese and words >= 5
    // characters. Validate short ASCII entries against whole tokens.
    const ascii = /^[a-z0-9]+$/.test(country.value) && country.value.length <= 4;
    if (!ascii || spaced.includes(` ${country.value} `)) return resultForCode(country.code);
  }

  for (const alias of CHINA_MAINLAND) {
    const value = normalize(alias);
    if (/^[a-z]+$/.test(value)) {
      if (spaced.includes(` ${value} `)) return resultForCode('CN');
    } else if (plainText.includes(value)) return resultForCode('CN');
  }
  // Explicit ISO codes survive punctuation-heavy vendor labels, e.g. SG-01.
  const upperTokens = raw.normalize('NFKC').match(/\b[A-Z]{2}\b/g) || [];
  for (const token of upperTokens) {
    if (token === 'IP' || token === 'SS' || token === 'HY' || token === 'TU') continue;
    if (COUNTRIES[token]) return resultForCode(token);
  }
  return null;
}

/** Normalize a country code for a compact API. */
export function geoForCode(code) {
  return resultForCode(String(code || '').toUpperCase());
}
