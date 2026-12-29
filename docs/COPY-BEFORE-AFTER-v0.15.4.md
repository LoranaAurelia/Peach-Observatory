# 0.15.4 文案对照

以下列出相对 0.15.3 的 73 处模板改动，不把模板差异当作实际阅读验收。实际组合后的 58 个变化段落见 [changed-paragraphs.md](copy-audit-v0.15.4/changed-paragraphs.md)，完整章节见 [reading-examples.md](copy-audit-v0.15.4/reading-examples.md)。

## 连句逻辑

少字段总结原先会组成“系统咱猜是 Windows 上的 Edge，浏览器报来的名字是这个”。现在分别处理系统与浏览器：有两项时为“咱猜你在 Windows 上用的是 Edge，浏览器给的信息里有这两个名字”；只有系统时为“系统应该是 Windows，这是浏览器给的说法”。

没有地名时，旧版不论误差是 18 米还是 150 公里，都会补“你应该就在这个点附近”。现在只有有效误差不超过 2 公里时保留这句；更粗或未知的精度仍显示原始坐标与误差说明。

全部猜测撤回后，旧版仍以“看看咱猜得对不对”开场，并说“这次咱能看出的就这些”。现在改为“这次没猜中，咱就不硬猜啦”，随后列出已撤回的类别及原始记录统计。仅撤回一部分时，其他有依据的分析仍保留。

## 模板逐项对照

### rules.json · chineseLocale.body

改前：你平时用中文比较多吧？咱看浏览器选的是中文，时区也设在东八区。

改后：你平时常用中文吧？浏览器的首选语言是中文，时区也设在东八区。

### local-analysis.json · hintsDetail

改前：还写着 {details}。

改后：浏览器提供的处理器信息是 {details}。

### local-analysis.json · modelDeclared

改前：欸，型号也有：“{model}”。这是浏览器自己报的，咱可没去翻你的设备设置。

改后：咦，连型号都有：{model}。这是浏览器直接告诉咱的。

### local-analysis.json · workerAligned

改前：后台运行的 Worker 也问过了，{count} 项可比信息都和页面对得上。

改后：咱也在后台问了一遍，{count} 项可比信息和页面里的结果一致。

### local-analysis.json · workerDifferent

改前：页面和后台的 Worker 连{fields}都没说一样。咱猜有兼容或隐私处理，只改到了一边。

改后：咱在页面和后台分别读了{fields}，结果不一样。咱猜有兼容或隐私处理，只改到了一边。

### local-analysis.json · capabilities

改前：{interfaces}，这些接口浏览器都说能用。咱还没运行对应功能，就先问到了支持情况。

改后：浏览器支持 {interfaces}。这里只查了支持情况，还没有逐项运行这些功能。

### local-analysis.json · denseScreen

改前：像素比是 {dpr}。网页里同样大小的字和图，可以用更多像素来画，网站也就知道该准备多细的图片了。

改后：像素比是 {dpr}，网页可以据此选择更高分辨率的图片。

### local-analysis.json · normalScreen

改前：像素比读到的是 {dpr}，网站准备图片时也能用上。

改后：像素比是 {dpr}，网页可以用它来选择图片分辨率。

### local-analysis.json · partialWindow

改前：你没把网页铺满屏幕吧？咱比了一下，网页窗口的宽和高都比屏幕小。

改后：你可能正开着一个较小的窗口。咱看到网页区域的宽和高，都明显小于屏幕。

### local-analysis.json · hybridInput

改前：既能触屏，又能用鼠标吧？触控、精细指针和悬停都报了支持，咱猜两种操作方式都有。

改后：这台设备能触屏，也能用鼠标或触控板吧？浏览器同时提供了触控、精细指针和悬停支持。

### local-analysis.json · hdrP3

改前：P3 广色域和 HDR 都报了支持。网站给你挑图片、视频时，已经能先按这个回答选版本了。实际效果还得播出来看。

改后：浏览器支持 P3 广色域和 HDR，网站可以据此选择图片和视频的版本。实际显示效果，咱还没测过。

### local-analysis.json · p3

改前：浏览器说能显示 P3 广色域，网站就能试着给你更宽色域的图片。

改后：浏览器支持 P3 广色域，网站可以据此提供色彩范围更广的图片。

### local-analysis.json · hdr

改前：浏览器说能显示 HDR，网站就能试着给你 HDR 视频。实际效果还得播放后看。

改后：浏览器支持 HDR，网站可以据此提供 HDR 视频。实际显示效果还要播放后看。

### local-analysis.json · quietPreferences

改前：深色模式开着，减少动画也开着。咱猜，你可能更喜欢暗一点、少晃动的界面。

改后：深色模式和减少动画都开着。咱猜你喜欢暗一点、少些动画的页面。

### local-analysis.json · reducedMotion

改前：减少动画开着。连你想让页面少动一点，网站都能直接读到。

改后：“减少动画”开着。咱猜你更喜欢少些动画的页面。

### local-analysis.json · darkPreference

改前：你可能更喜欢深色界面？浏览器给网站的配色偏好是深色。

改后：咱猜你喜欢深色界面，浏览器给出的配色偏好就是深色。

### local-analysis.json · resources

改前：咱还问到了 {cpu} 个逻辑处理器、约 {memory} GiB 的内存档位。没打开你的系统设置，浏览器就给了这组配置提示。

改后：浏览器告诉咱，有 {cpu} 个逻辑处理器可用，内存大致在 {memory} GiB 这一档。网站安排计算和缓存时，就能参考这两个数。

### local-analysis.json · modestResources

改前：{cpu} 个逻辑处理器、约 {memory} GiB 的内存档位，浏览器给的配置提示不高。网站可能会据此少开些计算、少占些缓存。

改后：{cpu} 个逻辑处理器，内存档位约 {memory} GiB，这组配置提示比较低。网站可能会据此减少计算量和缓存。

### local-analysis.json · cpuOnly

改前：浏览器说有 {cpu} 个逻辑处理器可用。网站想同时开几项计算，先问一下就有了参考。

改后：浏览器说有 {cpu} 个逻辑处理器可用，网站可以参考这个数安排并行计算。

### local-analysis.json · memoryOnly

改前：内存被报在约 {memory} GiB 这一档。网页不用打开系统设置，也能问到这个大致范围。

改后：内存大致在 {memory} GiB 这一档，这是浏览器给的估计。

### local-analysis.json · audioDigest

改前：声音也试了一下：网页自己合成了一段声音，算出一份摘要{rate}，没用麦克风。这份结果也能拿来比较，不过这次只做了一遍，还没验证能否重复。

改后：咱让网页在本地合成了一段声音，得到一份摘要{rate}，没用麦克风。它也能用于比较浏览器，不过这次只做了一遍，还没验证能否重复。

### local-analysis.json · fontDifference

改前：咱试着换了 {tested} 个字体名字，{different} 项让文字宽度变了。只看字变没变宽，网页就能试探字体；还不够列出完整的安装清单。

改后：咱用 {tested} 种字体名称试着绘制文字，{different} 项的文字宽度变了。网站可以这样试探可用字体，但还得不到完整的安装清单。

### local-analysis.json · storageRoom

改前：本站能用多少存储空间，浏览器也回答了：约 {quota} {unit}，目前用了{used}。这是网站的配额，倒推不出你的硬盘容量，也认不出无痕模式。

改后：浏览器给本站的存储配额约 {quota} {unit}，目前用了{used}。这是网站能用的空间，不能据此判断硬盘容量或是否开了无痕模式。

### local-analysis.json · permissionsGranted

改前：权限表里，{granted} 项允许、{prompt} 项待询问、{denied} 项不允许。咱只是查了状态，还没凭这张表打开设备或读取位置。

改后：权限状态里有 {granted} 项允许、{prompt} 项待询问、{denied} 项不允许。咱刚才只查了状态，没有因此打开设备或读取位置。

### local-analysis.json · permissionsDenied

改前：权限表里，{denied} 项不允许、{prompt} 项待询问。咱读到的是权限状态，还不能据此判断有没有设备。

改后：权限状态里有 {denied} 项不允许、{prompt} 项待询问。设备是否存在，还得另看。

### local-analysis.json · saveData

改前：省流量请求也开着。网站可以据此少传些大文件，不过还猜不出你用的是蜂窝还是 Wi-Fi。

改后：省流量模式开着，网站可以据此减少传输量。不过，这项设置还不能说明你用的是蜂窝还是 Wi-Fi。

### network-analysis.json · rtcMismatch

改前：你这边应该有代理或分流吧？访问网页是一个出口，WebRTC 准备实时连接时，却报了另一个公网候选地址。

改后：你应该用了代理或分流吧？访问网页时是一个出口，WebRTC 给出的公网候选地址却是另一个。

### network-analysis.json · noGeo

改前：地址到手了，但没有可用的地理资料。咱还猜不了出口在哪个国家。

改后：地址读到了，归属地没查到。咱还不知道这个出口在哪个国家。

### network-analysis.json · proxyLabels

改前：IPQuery 给这个出口贴了 {labels} 的标签。咱会先猜它是替你转发连接的。

改后：IPQuery 把这个出口标成了 {labels}，咱猜它在替你转发连接。

### network-analysis.json · proxyHosting

改前：它还被标成机房地址，这就更像租来转发流量的出口了。

改后：它还有机房标签，可能是租来的服务器出口。

### network-analysis.json · domesticRouteSplit

改前：你应该设了境内外分流，或者用了多个出口吧？咱分别试了中国大陆和海外的入口，它们看到的公网地址不一样。

改后：中国大陆和海外的观测点，看到的公网地址不一样。你应该开了分流，或者用了不止一个出口吧？

### network-analysis.json · regionalDifferentLead

改前：连网络归属也不一样，咱分开看看（ipapi.is）。

改后：几路请求查到的网络归属不同，咱分开给你看（ipapi.is）。

### permission-analysis.json · geolocation.precise

改前：浏览器给的误差半径{accuracy}，大致是{scale}这么大的范围。

改后：浏览器估计的误差半径{accuracy}，范围大致相当于{scale}。

### permission-analysis.json · geolocation.coarse

改前：不过误差半径{accuracy}，圈出的还是{scale}，咱认不出你在哪条街。

改后：误差半径{accuracy}，覆盖的还是{scale}。咱只能大致判断位置，细不到街道。

### permission-analysis.json · geolocation.withoutAccuracy

改前：浏览器没有给出可用的误差估计。点是有了，准到什么程度还不知道。

改后：浏览器没有给出可用的误差估计，咱还不知道这组坐标有多准。

### permission-analysis.json · geolocation.place

改前：{place}……你应该就在这一带吧？咱拿浏览器刚给的坐标查到了这个地名。

改后：{place}，你应该就在这一带吧？这是刚才那组坐标查到的地名。

### permission-analysis.json · geolocation.coordinates

改前：纬度 {latitude}，经度 {longitude}。放到地图上，就是一个能标出来的点。

改后：坐标是纬度 {latitude}、经度 {longitude}。

### permission-analysis.json · camera.virtual

改前：你选的是虚拟摄像头吧？名称里有这个标记，咱猜你的视频先经过了软件。

改后：咱猜你选的是虚拟摄像头：设备名称里有这个标记，视频应该由软件提供给网页。

### permission-analysis.json · camera.phoneUser

改前：应该是手机前置镜头。朝向写着“面向使用者”，再看前面的移动版浏览器和触控，咱猜是自拍用的那颗。

改后：应该是手机前置镜头。浏览器给的朝向是“面向使用者”，触控和移动版浏览器也符合手机的特征。

### permission-analysis.json · camera.phoneEnvironment

改前：应该是手机后置镜头。朝向写着“面向环境”，再看前面的移动版浏览器和触控，咱猜是朝外拍的那颗。

改后：应该是手机后置镜头。浏览器给的朝向是“面向环境”，触控和移动版浏览器也符合手机的特征。

### permission-analysis.json · camera.user

改前：咱猜是朝着你的镜头。它的方向写着“面向使用者”，通常就是自拍那一边。

改后：咱猜这颗镜头朝着你，浏览器给的方向是“面向使用者”。

### permission-analysis.json · camera.environment

改前：咱猜镜头朝着外面。方向写的是“面向环境”，在手机上通常就是后置镜头。

改后：咱猜这颗镜头朝外，浏览器给的方向是“面向环境”。手机上通常对应后置镜头。

### permission-analysis.json · camera.unknownFacing

改前：视频输入接通过了，但没报镜头朝向。咱还分不出是前置、后置还是外接。

改后：视频输入接通了，但浏览器没提供镜头朝向。咱还分不出是前置、后置还是外接。

### permission-analysis.json · camera.resolution

改前：给网页的画面是 {width} × {height} 像素，{orientation}{rate}。

改后：这次给网页的视频是 {width} × {height} 像素，{orientation}{rate}。

### permission-analysis.json · camera.noSettings

改前：视频输入接通过了，但没有提供完整的分辨率和帧率。

改后：视频输入接通了，但没有读到完整的分辨率和帧率。

### permission-analysis.json · microphone.bluetooth

改前：你接的是蓝牙音频设备吧？咱在输入名称里看到了蓝牙的标记。

改后：名称里写着蓝牙，你这次用的应该是蓝牙音频设备。

### permission-analysis.json · microphone.usb

改前：咱猜是 USB 音频设备，输入名称里就写着 USB。

改后：名称里写着 USB，咱猜这是通过 USB 接入的音频设备。

### permission-analysis.json · microphone.headset

改前：你选的应该是耳麦输入，名称里有耳麦或耳机的字样。

改后：名称里有耳麦或耳机的字样，咱猜你选的是耳麦输入。

### permission-analysis.json · microphone.speech

改前：{channels}，{processing}。咱猜这套设置偏向语音通话。

改后：{channels}，{processing}。咱猜这套配置主要是给语音通话用的。

### permission-analysis.json · microphone.unknown

改前：音频输入接通过了，不过声道数没报出来。

改后：音频输入接通了，不过浏览器没提供声道数。

### permission-analysis.json · microphone.rate

改前：采样率是 {rate} Hz，每个声道一秒采样 {rate} 次。

改后：采样率是 {rate} Hz，也就是每个声道一秒采样 {rate} 次。

### profile-analysis.json · device.identityOnly

改前：系统咱猜是 {system}{browser}，浏览器报来的名字是这个。

改后：系统应该是 {system}，这是浏览器给的说法。

### profile-analysis.json · device.identityWithBrowser

改前：（新增分支）

改后：咱猜你在 {system} 上用的是 {browser}，浏览器给的信息里有这两个名字。

### profile-analysis.json · graphics.qualcomm

改前：图形接口里那个 Adreno，属于高通的系列。

改后：Adreno 是高通的图形系列。

### profile-analysis.json · graphics.arm

改前：图形接口里那个 Mali，属于 Arm 的系列。

改后：Mali 是 Arm 的图形系列。

### profile-analysis.json · graphics.powervr

改前：PowerVR 这个图形系列，也常见于移动设备。

改后：PowerVR 这个图形系列常见于移动设备。

### profile-analysis.json · graphics.nvidia

改前：图形接口报的则是 NVIDIA。

改后：图形接口给出的厂商是 NVIDIA。

### profile-analysis.json · graphics.amd

改前：图形接口报的则是 AMD Radeon。

改后：图形接口给出的系列是 AMD Radeon。

### profile-analysis.json · graphics.intel

改前：图形接口报的是 Intel。

改后：图形接口给出的厂商是 Intel。

### profile-analysis.json · graphics.apple

改前：图形接口报的是 Apple。

改后：图形接口给出的厂商是 Apple。

### profile-analysis.json · locale

改前：你平时用中文比较多吧？浏览器选的是中文，时区也在东八区。

改后：你平时常用中文吧？浏览器选了中文，时区也设在东八区。

### profile-analysis.json · localeOnly

改前：你平时用{languageName}比较多吧？浏览器选的是{languageName}，时区在{timezoneName}。

改后：你平时常用{languageName}吧？浏览器选了{languageName}，时区设在{timezoneName}。

### profile-analysis.json · warning

改前：咱还没问你的名字，就已经猜了这些。拿去挑广告的话，网站可不会等你逐项确认。

改后：咱还没问你的名字呢。要是网站拿这些猜测给你排广告，你看到的内容就已经和别人不一样了。

### profile-analysis.json · languageOnly

改前：你平时用{languageName}比较多吧？浏览器把它选作了首选语言。

改后：你平时常用{languageName}吧？浏览器把{languageName}设成了首选语言。

### variants.json · summaryAllRetracted

改前：（新增分支）

改后：这次没猜中，咱就不硬猜啦。

### variants.json · gpuObserved

改前：图形接口报的是“{gpu}”。

改后：图形接口里写着“{gpu}”。

### variants.json · identityObserved

改前：咱猜你用的是 {system}，开着 {browser}。浏览器发来的资料里有这两个名字。

改后：咱猜你在用 {system}，浏览器是 {browser}。浏览器给的信息里有这两个名字。

### variants.json · identitySystemOnly

改前：系统应该是 {system} 吧？浏览器报来的名字是这个。

改后：系统应该是 {system}，这是浏览器给的说法。

### variants.json · hardwareDesktop

改前：咱猜你用的是电脑上的显卡。

改后：这是电脑上常见的显卡系列。

### variants.json · hardwareUnknown

改前：这个名字咱还没认出是哪一类。

改后：这个名称咱还没认出来，先不猜具体是哪种图形设备。

### variants.json · localePreference

改前：你平时用{languageName}比较多吧？咱看浏览器选的是{languageName}，时区设在{timezoneName}。

改后：你平时常用{languageName}吧？浏览器的首选语言是{languageName}，时区设在{timezoneName}。

### variants.json · languagePreference

改前：你平时用{languageName}比较多吧？浏览器把它选作了首选语言。

改后：你平时常用{languageName}吧？浏览器把{languageName}设成了首选语言。

### boot.json · welcome

改前：咱是雪桃。先别报名字，让咱猜猜？你选好模式，咱就从浏览器能读到的信息开始看。

改后：咱是雪桃。先不问你是谁，让咱猜猜，你用的是什么设备，又是怎么连过来的。选好模式就可以开始啦。
