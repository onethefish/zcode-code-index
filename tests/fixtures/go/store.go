package index

import (
	"context"
	"errors"
	"fmt"
	"io"
	"sync"
	alias "github.com/example/pkg/util"
	_ "embed"
)

var ErrNotFound = errors.New("not found")

const (
	// DefaultLimit is the default page size.
	DefaultLimit = 20
	MaxLimit     = 100
)

// Store stores records.
type Store[T any] struct {
	mu    sync.Mutex
	items []T
	Base
	*alias.Client
}

// Reader reads records.
type Reader[T any] interface {
	Read(ctx context.Context, id string) (T, error)
	fmt.Stringer
	io.Closer
}

type Alias = Store[int]
type ID string

type (
	Pair struct {
		A, B int
	}
	Handler func(ctx context.Context) error
)

var Global = helper("x")

// NewStore creates a Store.
func NewStore[T any](size int) *Store[T] {
	store := &Store[T]{}
	helper(size)
	fmt.Println("created")
	obj.member.method(size)
	alias.Do(size)
	fn := func(x int) int { return x + 1 }
	go worker(size)
	defer fn(size)
	return store
}

// Put stores a value.
func (s *Store[T]) Put(key string, value T) error {
	s.mu.Lock()
	return nil
}

func (p Pair) Sum() int {
	return p.A + p.B
}
