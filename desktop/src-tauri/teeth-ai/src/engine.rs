//! The network in ONNX Runtime, loaded from the installed files.

use std::path::Path;
use std::sync::Mutex;

use ort::session::builder::GraphOptimizationLevel;
use ort::session::Session;
use ort::value::Tensor;

use crate::infer::{Net, PATCH};
use crate::pack;
use crate::Error;

/// The library is loaded once for the life of the app.
static LOADED: Mutex<bool> = Mutex::new(false);

fn engine(err: impl std::fmt::Display) -> Error {
    let text = err.to_string();
    let memory = text.to_ascii_lowercase().contains("alloc");
    Error::new(if memory { "memory" } else { "engine" }, text)
}

pub struct Network {
    session: Session,
}

impl Network {
    pub fn load(dir: &Path) -> Result<Self, Error> {
        let Some(library) = pack::ENGINE else {
            return Err(Error::new("unsupported", "no engine for this computer"));
        };
        {
            let mut loaded = LOADED.lock().unwrap_or_else(|e| e.into_inner());
            if !*loaded {
                // Telemetry off: Voxa reports nothing to anyone.
                ort::init_from(dir.join(library.file)).map_err(engine)?.with_telemetry(false).commit();
                *loaded = true;
            }
        }
        let session = Session::builder()
            .map_err(engine)?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(engine)?
            .commit_from_file(dir.join(pack::GRAPH_FILE))
            .map_err(engine)?;
        Ok(Network { session })
    }
}

impl Net for Network {
    fn run(&mut self, patch: &[f32], take: &mut dyn FnMut(&[f32])) -> Result<(), Error> {
        let shape = [1usize, 1, PATCH[0], PATCH[1], PATCH[2]];
        let input = Tensor::from_array((shape, patch.to_vec())).map_err(engine)?;
        let outputs = self.session.run(ort::inputs!["image" => input]).map_err(engine)?;
        let (_, values) = outputs["logits"].try_extract_tensor::<f32>().map_err(engine)?;
        take(values);
        Ok(())
    }
}
