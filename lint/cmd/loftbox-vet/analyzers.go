package main

import (
	"golang.org/x/tools/go/analysis"
	"golang.org/x/tools/go/analysis/passes/appends"
	"golang.org/x/tools/go/analysis/passes/asmdecl"
	"golang.org/x/tools/go/analysis/passes/assign"
	"golang.org/x/tools/go/analysis/passes/atomic"
	"golang.org/x/tools/go/analysis/passes/bools"
	"golang.org/x/tools/go/analysis/passes/buildtag"
	"golang.org/x/tools/go/analysis/passes/cgocall"
	"golang.org/x/tools/go/analysis/passes/composite"
	"golang.org/x/tools/go/analysis/passes/copylock"
	"golang.org/x/tools/go/analysis/passes/defers"
	"golang.org/x/tools/go/analysis/passes/directive"
	"golang.org/x/tools/go/analysis/passes/errorsas"
	"golang.org/x/tools/go/analysis/passes/framepointer"
	"golang.org/x/tools/go/analysis/passes/hostport"
	"golang.org/x/tools/go/analysis/passes/httpresponse"
	"golang.org/x/tools/go/analysis/passes/ifaceassert"
	"golang.org/x/tools/go/analysis/passes/loopclosure"
	"golang.org/x/tools/go/analysis/passes/lostcancel"
	"golang.org/x/tools/go/analysis/passes/nilfunc"
	"golang.org/x/tools/go/analysis/passes/printf"
	"golang.org/x/tools/go/analysis/passes/shift"
	"golang.org/x/tools/go/analysis/passes/sigchanyzer"
	"golang.org/x/tools/go/analysis/passes/slog"
	"golang.org/x/tools/go/analysis/passes/stdmethods"
	"golang.org/x/tools/go/analysis/passes/stdversion"
	"golang.org/x/tools/go/analysis/passes/stringintconv"
	"golang.org/x/tools/go/analysis/passes/structtag"
	"golang.org/x/tools/go/analysis/passes/testinggoroutine"
	"golang.org/x/tools/go/analysis/passes/tests"
	"golang.org/x/tools/go/analysis/passes/timeformat"
	"golang.org/x/tools/go/analysis/passes/unmarshal"
	"golang.org/x/tools/go/analysis/passes/unreachable"
	"golang.org/x/tools/go/analysis/passes/unsafeptr"
	"golang.org/x/tools/go/analysis/passes/unusedresult"
	"golang.org/x/tools/go/analysis/passes/waitgroup"
	sclint "honnef.co/go/tools/analysis/lint"
	"honnef.co/go/tools/simple"
	"honnef.co/go/tools/staticcheck"
	"honnef.co/go/tools/stylecheck"
	"honnef.co/go/tools/unused"

	"loftbox/lint/repo"
	"loftbox/lint/vet/boundaries"
	"loftbox/lint/vet/confinedfs"
	"loftbox/lint/vet/ctxflow"
	"loftbox/lint/vet/errwrap"
	"loftbox/lint/vet/gofmt"
	"loftbox/lint/vet/httpclient"
	"loftbox/lint/vet/listenaddr"
	"loftbox/lint/vet/nocomments"
	"loftbox/lint/vet/nofatal"
	"loftbox/lint/vet/nosleep"
	"loftbox/lint/vet/secrettype"
	"loftbox/lint/vet/tenantid"
	"loftbox/lint/vet/testskip"
)

var loftbox = []*analysis.Analyzer{
	nocomments.Analyzer,
	boundaries.Analyzer,
	listenaddr.Analyzer,
	httpclient.Analyzer,
	secrettype.Analyzer,
	confinedfs.Analyzer,
	tenantid.Analyzer,
	ctxflow.Analyzer,
	nosleep.Analyzer,
	nofatal.Analyzer,
	errwrap.Analyzer,
	testskip.Analyzer,
	gofmt.Analyzer,
}

var vet = []*analysis.Analyzer{
	appends.Analyzer, asmdecl.Analyzer, assign.Analyzer, atomic.Analyzer, bools.Analyzer,
	buildtag.Analyzer, cgocall.Analyzer, composite.Analyzer, copylock.Analyzer, defers.Analyzer,
	directive.Analyzer, errorsas.Analyzer, framepointer.Analyzer, hostport.Analyzer,
	httpresponse.Analyzer, ifaceassert.Analyzer, loopclosure.Analyzer, lostcancel.Analyzer,
	nilfunc.Analyzer, printf.Analyzer, shift.Analyzer, sigchanyzer.Analyzer, slog.Analyzer,
	stdmethods.Analyzer, stdversion.Analyzer, stringintconv.Analyzer, structtag.Analyzer,
	testinggoroutine.Analyzer, tests.Analyzer, timeformat.Analyzer, unmarshal.Analyzer,
	unreachable.Analyzer, unsafeptr.Analyzer, unusedresult.Analyzer, waitgroup.Analyzer,
}

var staticcheckOff = map[string]bool{"ST1000": true, "ST1020": true, "ST1021": true, "ST1022": true}

func analyzers() []*analysis.Analyzer {
	all := append([]*analysis.Analyzer{}, loftbox...)
	all = append(all, vet...)
	for _, group := range [][]*sclint.Analyzer{simple.Analyzers, staticcheck.Analyzers, stylecheck.Analyzers} {
		for _, a := range group {
			if !staticcheckOff[a.Analyzer.Name] {
				all = append(all, a.Analyzer)
			}
		}
	}
	return append(all, unused.Analyzer.Analyzer)
}

func ruleNames(all []*analysis.Analyzer) map[string]bool {
	names := map[string]bool{repo.NoShell: true}
	for _, a := range all {
		names[a.Name] = true
	}
	return names
}
