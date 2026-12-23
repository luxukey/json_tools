use serde::Serialize;

const MIB: u64 = 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum MemoryPressure {
    Normal,
    Warning,
    Critical,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceResources {
    pub pressure: MemoryPressure,
    pub text_limit: u64,
}

impl MemoryPressure {
    pub fn resources(self) -> WorkspaceResources {
        let text_limit = match self {
            Self::Normal => 48 * MIB,
            Self::Warning => 16 * MIB,
            Self::Critical => 0,
        };
        WorkspaceResources {
            pressure: self,
            text_limit,
        }
    }

    pub fn editable_limit(self, available: Option<u64>) -> u64 {
        let per_file = match self {
            Self::Normal => 32 * MIB,
            Self::Warning => 10 * MIB,
            Self::Critical => 0,
        };
        available.unwrap_or(per_file).min(per_file)
    }

    pub fn comparison_limit(self) -> u64 {
        match self {
            Self::Normal | Self::Warning => 2 * MIB,
            Self::Critical => 0,
        }
    }
}

#[cfg(any(target_os = "macos", test))]
fn pressure_from_darwin(value: i32) -> MemoryPressure {
    match value {
        4 => MemoryPressure::Critical,
        2 => MemoryPressure::Warning,
        _ => MemoryPressure::Normal,
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn current_memory_pressure() -> MemoryPressure {
    let mut level: libc::c_int = 0;
    let mut size = std::mem::size_of_val(&level);
    // Darwin exposes the same normal, warning and critical levels as dispatch memory pressure.
    let result = unsafe {
        libc::sysctlbyname(
            c"kern.memorystatus_vm_pressure_level".as_ptr(),
            (&mut level as *mut libc::c_int).cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    if result == 0 && size == std::mem::size_of_val(&level) {
        pressure_from_darwin(level)
    } else {
        MemoryPressure::Normal
    }
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn current_memory_pressure() -> MemoryPressure {
    MemoryPressure::Normal
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pressure_tightens_limits_without_raising_the_callers_budget() {
        let normal = pressure_from_darwin(1);
        let warning = pressure_from_darwin(2);
        let critical = pressure_from_darwin(4);
        assert_eq!(normal.resources().text_limit, 48 * MIB);
        assert_eq!(warning.resources().text_limit, 16 * MIB);
        assert_eq!(warning.editable_limit(Some(8 * MIB)), 8 * MIB);
        assert_eq!(warning.editable_limit(Some(10 * MIB)), 10 * MIB);
        assert_eq!(warning.editable_limit(Some(16 * MIB)), 10 * MIB);
        assert_eq!(warning.editable_limit(Some(17)), 17);
        assert_eq!(warning.comparison_limit(), 2 * MIB);
        assert_eq!(critical.editable_limit(Some(8 * MIB)), 0);
        assert_eq!(critical.comparison_limit(), 0);
    }
}
