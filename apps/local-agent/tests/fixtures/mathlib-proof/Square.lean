import Mathlib.Tactic.Ring.Basic

theorem spike_square (x : Nat) :
    (x + 1) * (x + 1) = x * x + 2 * x + 1 := by
  ring1

#print axioms spike_square
