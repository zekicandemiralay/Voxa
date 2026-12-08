//! Exactly what gets downloaded. A new model or engine means a new `PACK_ID`.

/// Written beside the installed files; anything else counts as not installed.
pub const PACK_ID: &str = "teeth-1: TotalSegmentator v2.5.0 Dataset113_ToothFairy3, ONNX Runtime 1.23.2";

pub struct Download {
    pub url: &'static str,
    pub sha256: &'static str,
    pub bytes: u64,
}

/// The authors' own release of the model (a zip holding a PyTorch checkpoint).
pub const MODEL: Download = Download {
    url: "https://github.com/wasserth/TotalSegmentator/releases/download/v2.5.0-weights/Dataset113_ToothFairy3.zip",
    sha256: "cf28693eec49b7a8448e2ebf0a372da41855a099a26d52d1cffe15a3c7e4b740",
    bytes: 232_066_830,
};
/// The checkpoint inside it.
pub const CHECKPOINT: &str = "fold_0/checkpoint_final.pth";

/// The network without its weights, and where in the checkpoint each of them is.
pub const GRAPH: &[u8] = include_bytes!("../model/teeth.onnx");
pub const PARTS: &str = include_str!("../model/teeth.parts");

pub const GRAPH_FILE: &str = "teeth.onnx";
pub const WEIGHTS_FILE: &str = "teeth.weights";
pub const WEIGHTS_BYTES: u64 = 123_147_832;
pub const WEIGHTS_SHA256: &str = "ca101bbabbdbc58969d1ae0adf8cda3e043614690902761317df13d915d79cae";

pub struct Engine {
    pub download: Download,
    /// The library inside the archive (its path ends with this).
    pub member: &'static str,
    /// Its name once installed.
    pub file: &'static str,
}

#[cfg(all(windows, target_arch = "x86_64"))]
pub const ENGINE: Option<Engine> = Some(Engine {
    download: Download {
        url: "https://github.com/microsoft/onnxruntime/releases/download/v1.23.2/onnxruntime-win-x64-1.23.2.zip",
        sha256: "0b38df9af21834e41e73d602d90db5cb06dbd1ca618948b8f1d66d607ac9f3cd",
        bytes: 78_127_794,
    },
    member: "/lib/onnxruntime.dll",
    file: "onnxruntime.dll",
});

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
pub const ENGINE: Option<Engine> = Some(Engine {
    download: Download {
        url: "https://github.com/microsoft/onnxruntime/releases/download/v1.23.2/onnxruntime-osx-arm64-1.23.2.tgz",
        sha256: "b4d513ab2b26f088c66891dbbc1408166708773d7cc4163de7bdca0e9bbb7856",
        bytes: 9_999_931,
    },
    member: "/lib/libonnxruntime.1.23.2.dylib",
    file: "libonnxruntime.dylib",
});

#[cfg(all(target_os = "macos", target_arch = "x86_64"))]
pub const ENGINE: Option<Engine> = Some(Engine {
    download: Download {
        url: "https://github.com/microsoft/onnxruntime/releases/download/v1.23.2/onnxruntime-osx-x86_64-1.23.2.tgz",
        sha256: "d10359e16347b57d9959f7e80a225a5b4a66ed7d7e007274a15cae86836485a6",
        bytes: 11_676_322,
    },
    member: "/lib/libonnxruntime.1.23.2.dylib",
    file: "libonnxruntime.dylib",
});

#[cfg(not(any(
    all(windows, target_arch = "x86_64"),
    all(target_os = "macos", any(target_arch = "aarch64", target_arch = "x86_64"))
)))]
pub const ENGINE: Option<Engine> = None;

/// The oldest macOS Microsoft's library runs on (the app itself runs on older ones).
/// Look this up again with a new engine: it is in the library's own header.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const OLDEST_MAC: (u32, u32) = (13, 4);

/// (major, minor) out of macOS's SystemVersion.plist.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn mac_version(plist: &str) -> Option<(u32, u32)> {
    let value = plist.split("<key>ProductVersion</key>").nth(1)?.split("<string>").nth(1)?.split("</string>").next()?;
    let mut parts = value.trim().split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next().map_or(Some(0), |p| p.parse().ok())?;
    Some((major, minor))
}

/// Whether this computer can run it at all; where it cannot, it is not offered.
pub fn supported() -> bool {
    #[cfg(target_os = "macos")]
    if std::fs::read_to_string("/System/Library/CoreServices/SystemVersion.plist")
        .ok()
        .and_then(|text| mac_version(&text))
        .is_some_and(|version| version < OLDEST_MAC)
    {
        return false;
    }
    ENGINE.is_some()
}

/// The whole download, for showing before it starts.
pub fn download_bytes() -> u64 {
    ENGINE.map_or(0, |e| e.download.bytes + MODEL.bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_mac_too_old_for_the_engine_is_known_by_its_version() {
        let plist = |v: &str| format!("<dict>\n\t<key>ProductName</key>\n\t<string>macOS</string>\n\t<key>ProductVersion</key>\n\t<string>{v}</string>\n</dict>");
        assert_eq!(mac_version(&plist("12.7.6")), Some((12, 7)));
        assert_eq!(mac_version(&plist("15")), Some((15, 0)));
        assert!(mac_version(&plist("13.3")).unwrap() < OLDEST_MAC);
        assert!(mac_version(&plist("13.4")).unwrap() >= OLDEST_MAC);
        assert!(mac_version(&plist("26.0")).unwrap() >= OLDEST_MAC);
        assert_eq!(mac_version("something else"), None);
    }
}
